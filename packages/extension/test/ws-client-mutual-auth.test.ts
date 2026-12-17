import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { computeServerProof, randomNonce } from "@chaperone/shared";
import { WsClient } from "../src/background/ws-client";

beforeEach(() => {
  (globalThis as Record<string, unknown>).chrome = {
    runtime: { getManifest: () => ({ version: "0.1.0-test" }) },
  };
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).chrome;
});

type Mode = "valid" | "invalid-proof" | "no-proof" | "no-auth-ok";

function startFakeServer(token: string, mode: Mode) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, srv) {
      if (srv.upgrade(request)) return;
      return new Response("no");
    },
    websocket: {
      open(ws) {
        ws.send(JSON.stringify({ type: "challenge", challengeId: "c1", challenge: "server-nonce-1234" }));
      },
      async message(ws, raw) {
        const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(text) as Record<string, unknown>;
        } catch {
          return;
        }
        if (message.type !== "auth-response") return;
        if (mode === "no-auth-ok") {
          ws.send(JSON.stringify({ type: "tool-call", requestId: "r1", tool: "snapshot", args: { reason: "test" } }));
          return;
        }
        const proof =
          mode === "no-proof"
            ? undefined
            : mode === "invalid-proof"
              ? "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
              : await computeServerProof(token, String(message.clientNonce));
        const authOk: Record<string, unknown> = { type: "auth-ok", sessionId: "s1" };
        if (proof !== undefined) authOk.proof = proof;
        ws.send(JSON.stringify(authOk));
        ws.send(JSON.stringify({ type: "tool-call", requestId: "r1", tool: "snapshot", args: { reason: "test" } }));
      },
    },
  });
  return { server, port: server.port };
}

function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error("timed out"));
      setTimeout(tick, 20);
    };
    tick();
  });
}

describe("WsClient mutual auth", () => {
  test("dispatches tool-call only after the server proves token knowledge", async () => {
    const token = randomNonce(32);
    const { server, port } = startFakeServer(token, "valid");
    const calls: Array<{ tool: string; reason: unknown }> = [];
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      {
        onToolCall: (_requestId, tool, args) => calls.push({ tool, reason: args.reason }),
        onStatus: (status) => statuses.push(status),
      },
    );
    try {
      client.connect();
      await waitFor(() => calls.length > 0);
      expect(calls[0]).toEqual({ tool: "snapshot", reason: "test" });
      expect(statuses).toContain("connected");
    } finally {
      client.disconnect();
      server.stop(true);
    }
  });

  test("ignores tool-call when the server proof is wrong", async () => {
    const token = randomNonce(32);
    const { server, port } = startFakeServer(token, "invalid-proof");
    const calls: unknown[] = [];
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      {
        onToolCall: (...args) => calls.push(args),
        onStatus: (status) => statuses.push(status),
      },
    );
    try {
      client.connect();
      await waitFor(() => statuses.includes("auth-failed"));
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(calls.length).toBe(0);
      expect(statuses).not.toContain("connected");
    } finally {
      client.disconnect();
      server.stop(true);
    }
  });

  test("ignores tool-call when auth-ok carries no proof", async () => {
    const token = randomNonce(32);
    const { server, port } = startFakeServer(token, "no-proof");
    const calls: unknown[] = [];
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      {
        onToolCall: (...args) => calls.push(args),
        onStatus: (status) => statuses.push(status),
      },
    );
    try {
      client.connect();
      await waitFor(() => statuses.includes("auth-failed"));
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(calls.length).toBe(0);
    } finally {
      client.disconnect();
      server.stop(true);
    }
  });

  test("ignores tool-call that arrives before any auth-ok", async () => {
    const token = randomNonce(32);
    const { server, port } = startFakeServer(token, "no-auth-ok");
    const calls: unknown[] = [];
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      {
        onToolCall: (...args) => calls.push(args),
        onStatus: (status) => statuses.push(status),
      },
    );
    try {
      client.connect();
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(calls.length).toBe(0);
      expect(statuses).not.toContain("connected");
    } finally {
      client.disconnect();
      server.stop(true);
    }
  });

  test("rejects a non-loopback serverUrl without connecting", async () => {
    const token = randomNonce(32);
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: "ws://192.0.2.1:47100", authToken: token },
      { onToolCall: () => {}, onStatus: (status) => statuses.push(status) },
    );
    client.connect();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(statuses).toContain("auth-failed");
    expect(client.isOpen).toBe(false);
    client.disconnect();
  });
});
