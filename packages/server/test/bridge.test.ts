import { afterEach, describe, expect, test } from "bun:test";
import WebSocket from "ws";
import { computeChallengeResponse, computeServerProof, randomNonce, verifyServerProof } from "@chaperone/shared";
import { Bridge } from "../src/bridge";

const TOKEN = randomNonce(32);
const EXTENSION_ORIGIN = "chrome-extension://abcdefghijklmnop";
const bridges: Bridge[] = [];

interface TestClient {
  socket: WebSocket;
  next(): Promise<Record<string, unknown>>;
  closed: Promise<number>;
}

function startBridge(extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}): Promise<{ bridge: Bridge; port: number }> {
  const bridge = new Bridge({ port: 0, token: TOKEN, logger: () => {}, ...extra });
  bridges.push(bridge);
  return bridge.start(0).then((port) => ({ bridge, port }));
}

afterEach(async () => {
  while (bridges.length) await bridges.pop()!.stop();
});

async function connect(port: number, origin: string): Promise<TestClient> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { origin } });
  const queue: Record<string, unknown>[] = [];
  const waiters: Array<(value: Record<string, unknown>) => void> = [];
  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString()) as Record<string, unknown>;
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });
  const closed = new Promise<number>((resolve) => socket.on("close", (code) => resolve(code)));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  return {
    socket,
    closed,
    next: () =>
      new Promise((resolve, reject) => {
        const queued = queue.shift();
        if (queued) return resolve(queued);
        const timer = setTimeout(() => reject(new Error("timed out waiting for message")), 3000);
        waiters.push((value) => {
          clearTimeout(timer);
          resolve(value);
        });
      }),
  };
}

async function authenticate(port: number): Promise<{ client: TestClient; bridge: Bridge; clientNonce: string }> {
  const bridge = bridges.at(-1)!;
  const client = await connect(port, EXTENSION_ORIGIN);
  const challenge = await client.next();
  client.socket.send(JSON.stringify({ type: "hello", protocol: 1, role: "extension", version: "test" }));
  const clientNonce = randomNonce(32);
  const response = await computeChallengeResponse(TOKEN, String(challenge.challenge));
  client.socket.send(
    JSON.stringify({ type: "auth-response", challengeId: challenge.challengeId, response, clientNonce }),
  );
  const ok = await client.next();
  expect(ok.type).toBe("auth-ok");
  expect(typeof ok.llm).toBe("boolean");
  return { client, bridge, clientNonce };
}

describe("Bridge", () => {
  test("rejects connections from a non-extension origin", async () => {
    const { port } = await startBridge();
    const client = await connect(port, "https://evil.test");
    expect(await client.closed).toBe(4403);
  });

  test("rejects a wrong token", async () => {
    const { port } = await startBridge();
    const client = await connect(port, EXTENSION_ORIGIN);
    const challenge = await client.next();
    client.socket.send(JSON.stringify({ type: "hello", protocol: 1, role: "extension", version: "test" }));
    const wrong = await computeChallengeResponse(randomNonce(32), String(challenge.challenge));
    client.socket.send(JSON.stringify({ type: "auth-response", challengeId: challenge.challengeId, response: wrong }));
    expect(await client.closed).toBe(4401);
  });

  test("rejects tool messages before authentication", async () => {
    const { port } = await startBridge();
    const client = await connect(port, EXTENSION_ORIGIN);
    await client.next();
    client.socket.send(JSON.stringify({ type: "tabs-updated", tabs: [] }));
    expect(await client.closed).toBe(4401);
  });

  test("authenticates and completes a tool round-trip", async () => {
    const { port } = await startBridge();
    const { client, bridge } = await authenticate(port);
    expect(bridge.connected).toBe(true);

    const call = bridge.callTool("list_attached_tabs", { reason: "check tabs" });
    const request = await client.next();
    expect(request.type).toBe("tool-call");
    expect(request.tool).toBe("list_attached_tabs");
    client.socket.send(
      JSON.stringify({
        type: "tool-result",
        requestId: request.requestId,
        ok: true,
        data: {
          meta: { origin: "chrome-extension://self", risk: "read", decision: "allow", approver: "policy" },
          result: [],
        },
      }),
    );
    const outcome = await call;
    expect(outcome.ok).toBe(true);
    client.socket.close();
  });

  test("callTool fails fast when no extension is connected", async () => {
    const { bridge } = await startBridge();
    await expect(bridge.callTool("snapshot", { reason: "test" })).rejects.toMatchObject({ code: "extension-not-connected" });
  });

  test("a second connection replaces the first", async () => {
    const { port } = await startBridge();
    const first = await authenticate(port);
    const second = await authenticate(port);
    expect(await first.client.closed).toBe(4409);
    expect(second.bridge.connected).toBe(true);
    second.client.socket.close();
  });

  test("an unauthenticated connection cannot displace an authenticated one", async () => {
    const { port } = await startBridge();
    const { client, bridge } = await authenticate(port);
    expect(bridge.connected).toBe(true);
    // A local process that claims an extension origin but proves nothing.
    const attacker = await connect(port, EXTENSION_ORIGIN);
    await attacker.next(); // challenge
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(bridge.connected).toBe(true);
    const call = bridge.callTool("list_attached_tabs", { reason: "still works" });
    const request = await client.next();
    expect(request.type).toBe("tool-call");
    client.socket.send(
      JSON.stringify({
        type: "tool-result",
        requestId: request.requestId,
        ok: true,
        data: {
          meta: { origin: "chrome-extension://self", risk: "read", decision: "allow", approver: "policy" },
          result: [],
        },
      }),
    );
    expect((await call).ok).toBe(true);
    attacker.socket.close();
  });

  test("a non-extension origin is rejected even with the right token", async () => {
    const { port } = await startBridge();
    const client = await connect(port, "https://evil.test");
    expect(await client.closed).toBe(4403);
  });

  test("auth-ok carries a proof over the extension's client nonce", async () => {
    const { port } = await startBridge();
    const bridge = bridges.at(-1)!;
    const client = await connect(port, EXTENSION_ORIGIN);
    const challenge = await client.next();
    client.socket.send(JSON.stringify({ type: "hello", protocol: 1, role: "extension", version: "test" }));
    const clientNonce = randomNonce(32);
    const response = await computeChallengeResponse(TOKEN, String(challenge.challenge));
    client.socket.send(
      JSON.stringify({ type: "auth-response", challengeId: challenge.challengeId, response, clientNonce }),
    );
    const ok = await client.next();
    expect(ok.type).toBe("auth-ok");
    expect(typeof ok.proof).toBe("string");
    expect(await verifyServerProof(TOKEN, clientNonce, String(ok.proof))).toBe(true);
    expect(await verifyServerProof(TOKEN, randomNonce(32), String(ok.proof))).toBe(false);
    void bridge;
    client.socket.close();
  });

  test("rejects an auth-response without a client nonce", async () => {
    const { port } = await startBridge();
    const client = await connect(port, EXTENSION_ORIGIN);
    const challenge = await client.next();
    client.socket.send(JSON.stringify({ type: "hello", protocol: 1, role: "extension", version: "test" }));
    const response = await computeChallengeResponse(TOKEN, String(challenge.challenge));
    client.socket.send(JSON.stringify({ type: "auth-response", challengeId: challenge.challengeId, response }));
    expect(await client.closed).toBe(4401);
  });

  test("auth-ok advertises llm false when no classifier is configured", async () => {
    const { port } = await startBridge();
    const bridge = bridges.at(-1)!;
    const client = await connect(port, EXTENSION_ORIGIN);
    const challenge = await client.next();
    client.socket.send(JSON.stringify({ type: "hello", protocol: 1, role: "extension", version: "test" }));
    const clientNonce = randomNonce(32);
    const response = await computeChallengeResponse(TOKEN, String(challenge.challenge));
    client.socket.send(JSON.stringify({ type: "auth-response", challengeId: challenge.challengeId, response, clientNonce }));
    const ok = await client.next();
    expect(ok.type).toBe("auth-ok");
    expect(ok.llm).toBe(false);
    void bridge;
    client.socket.close();
  });

  test("answers llm-classify-request from the configured classifier", async () => {
    const seen: unknown[] = [];
    const { port } = await startBridge({
      llmClassifier: async (target) => {
        seen.push(target);
        return { risk: "commit", reason: "looks destructive" };
      },
    });
    const bridge = bridges.at(-1)!;
    const client = await connect(port, EXTENSION_ORIGIN);
    const challenge = await client.next();
    client.socket.send(JSON.stringify({ type: "hello", protocol: 1, role: "extension", version: "test" }));
    const clientNonce = randomNonce(32);
    const response = await computeChallengeResponse(TOKEN, String(challenge.challenge));
    client.socket.send(JSON.stringify({ type: "auth-response", challengeId: challenge.challengeId, response, clientNonce }));
    const ok = await client.next();
    expect(ok.type).toBe("auth-ok");
    expect(ok.llm).toBe(true);
    void bridge;
    client.socket.send(
      JSON.stringify({
        type: "llm-classify-request",
        requestId: "l1",
        target: { role: "button", name: "Continue", visibleText: "Continue", sectionLabel: "Delete account" },
      }),
    );
    const reply = await client.next();
    expect(reply.type).toBe("llm-classify-response");
    expect(reply.requestId).toBe("l1");
    expect(reply.ok).toBe(true);
    expect(reply.risk).toBe("commit");
    expect(reply.reason).toBe("looks destructive");
    expect(JSON.stringify(seen)).toContain("Continue");
    client.socket.close();
  });

  test("reports llm-disabled when no classifier is configured", async () => {
    const { port } = await startBridge();
    const { client } = await authenticate(port);
    client.socket.send(
      JSON.stringify({
        type: "llm-classify-request",
        requestId: "l2",
        target: { role: "button", name: "Continue", visibleText: "Continue" },
      }),
    );
    const reply = await client.next();
    expect(reply.type).toBe("llm-classify-response");
    expect(reply.ok).toBe(false);
    expect(reply.error).toBe("llm-disabled");
    client.socket.close();
  });

  test("a classifier failure yields an error response", async () => {
    const { port } = await startBridge({
      llmClassifier: async () => {
        throw new Error("boom");
      },
    });
    const { client } = await authenticate(port);
    client.socket.send(
      JSON.stringify({
        type: "llm-classify-request",
        requestId: "l3",
        target: { role: "button", name: "Continue", visibleText: "Continue" },
      }),
    );
    const reply = await client.next();
    expect(reply.type).toBe("llm-classify-response");
    expect(reply.ok).toBe(false);
    expect(reply.error).toBe("llm-error");
    client.socket.close();
  });

  test("null message is rejected as a protocol error", async () => {
    const { port } = await startBridge();
    const client = await connect(port, EXTENSION_ORIGIN);
    await client.next(); // challenge
    client.socket.send("null");
    expect(await client.closed).toBe(4400);
  });

  test("array message is rejected as a protocol error", async () => {
    const { port } = await startBridge();
    const client = await connect(port, EXTENSION_ORIGIN);
    await client.next();
    client.socket.send("[]");
    expect(await client.closed).toBe(4400);
  });

  test("a message with a non-string type is rejected as a protocol error", async () => {
    const { port } = await startBridge();
    const client = await connect(port, EXTENSION_ORIGIN);
    await client.next();
    client.socket.send(JSON.stringify({ type: 42 }));
    expect(await client.closed).toBe(4400);
  });

  test("null message after authentication closes the connection", async () => {
    const { port } = await startBridge();
    const { client } = await authenticate(port);
    client.socket.send("null");
    expect(await client.closed).toBe(4400);
  });

  test("an unauthenticated socket is closed after the auth timeout", async () => {
    const bridge = new Bridge({ port: 0, token: TOKEN, authTimeoutMs: 150, logger: () => {} });
    bridges.push(bridge);
    const port = await bridge.start(0);
    const client = await connect(port, EXTENSION_ORIGIN);
    await client.next(); // challenge, then stay silent
    expect(await client.closed).toBe(4401);
  });

  test("an authenticated socket is not closed by the auth timeout", async () => {
    const bridge = new Bridge({ port: 0, token: TOKEN, authTimeoutMs: 150, logger: () => {} });
    bridges.push(bridge);
    const port = await bridge.start(0);
    const { client } = await authenticate(port);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(bridge.connected).toBe(true);
    expect(client.socket.readyState).toBe(1);
    client.socket.close();
  });

  test("oversized frames are rejected by maxPayload", async () => {
    const bridge = new Bridge({ port: 0, token: TOKEN, maxPayload: 512, logger: () => {} });
    bridges.push(bridge);
    const port = await bridge.start(0);
    const client = await connect(port, EXTENSION_ORIGIN);
    await client.next();
    client.socket.send("x".repeat(4096));
    expect(await client.closed).toBe(1009);
  });
});
