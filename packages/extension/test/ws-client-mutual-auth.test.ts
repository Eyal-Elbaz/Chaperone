import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { computeServerProof, randomNonce } from "@chaperone/shared";
import { WsClient } from "../src/background/ws-client";
import { acquireChrome } from "./support/chrome-lock";

const RealWebSocket = globalThis.WebSocket;

let releaseChrome: (() => void) | undefined;

beforeEach(async () => {
  releaseChrome = await acquireChrome({
    runtime: { getManifest: () => ({ version: "0.1.0-test" }) },
  });
});

afterEach(() => {
  releaseChrome?.();
  releaseChrome = undefined;
  (globalThis as Record<string, unknown>).WebSocket = RealWebSocket;
});

type Mode = "valid" | "invalid-proof" | "no-proof" | "no-auth-ok" | "llm";

interface FakeSocket {
  url: string;
  readyState: number;
  send(raw: string): void;
  close(code?: number): void;
}

function installFakeWebSocket(token: string, mode: Mode): { sockets: FakeSocket[] } {
  const sockets: FakeSocket[] = [];

  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event?: unknown) => void) | null = null;
    onerror: ((event?: unknown) => void) | null = null;

    constructor(public url: string) {
      sockets.push(this);
      setTimeout(() => this.handleOpen(), 0);
    }

    send(raw: string): void {
      void this.handleClientMessage(raw);
    }

    close(code = 1000): void {
      if (this.readyState === 3) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ code }), 0);
    }

    private deliver(message: unknown): void {
      if (this.readyState !== 1) return;
      this.onmessage?.({ data: JSON.stringify(message) });
    }

    private handleOpen(): void {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.();
      this.deliver({ type: "challenge", challengeId: "c1", challenge: "server-nonce-1234" });
    }

    private async handleClientMessage(raw: string): Promise<void> {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return;
      }
      if (message.type === "llm-classify-request") {
        this.deliver({
          type: "llm-classify-response",
          requestId: message.requestId,
          ok: true,
          risk: "commit",
          reason: "fake suggestion",
        });
        return;
      }
      if (message.type !== "auth-response") return;
      if (mode === "no-auth-ok") {
        this.deliver({ type: "tool-call", requestId: "r1", tool: "snapshot", args: { reason: "test" } });
        return;
      }
      const proof =
        mode === "no-proof"
          ? undefined
          : mode === "invalid-proof"
            ? "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
            : await computeServerProof(token, String(message.clientNonce));
      const authOk: Record<string, unknown> = { type: "auth-ok", sessionId: "s1", llm: mode === "llm" };
      if (proof !== undefined) authOk.proof = proof;
      this.deliver(authOk);
      if (mode === "llm") return;
      this.deliver({ type: "tool-call", requestId: "r1", tool: "snapshot", args: { reason: "test" } });
    }
  }

  (globalThis as Record<string, unknown>).WebSocket = FakeWebSocket;
  return { sockets };
}

function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error("timed out"));
      setTimeout(tick, 10);
    };
    tick();
  });
}

describe("WsClient mutual auth", () => {
  test("dispatches tool-call only after the server proves token knowledge", async () => {
    const token = randomNonce(32);
    installFakeWebSocket(token, "valid");
    const calls: Array<{ tool: string; reason: unknown }> = [];
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: "ws://127.0.0.1:47100", authToken: token },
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
    }
  });

  test("ignores tool-call when the server proof is wrong", async () => {
    const token = randomNonce(32);
    installFakeWebSocket(token, "invalid-proof");
    const calls: unknown[] = [];
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: "ws://127.0.0.1:47100", authToken: token },
      {
        onToolCall: (...args) => calls.push(args),
        onStatus: (status) => statuses.push(status),
      },
    );
    try {
      client.connect();
      await waitFor(() => statuses.includes("auth-failed"));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls.length).toBe(0);
      expect(statuses).not.toContain("connected");
    } finally {
      client.disconnect();
    }
  });

  test("ignores tool-call when auth-ok carries no proof", async () => {
    const token = randomNonce(32);
    installFakeWebSocket(token, "no-proof");
    const calls: unknown[] = [];
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: "ws://127.0.0.1:47100", authToken: token },
      {
        onToolCall: (...args) => calls.push(args),
        onStatus: (status) => statuses.push(status),
      },
    );
    try {
      client.connect();
      await waitFor(() => statuses.includes("auth-failed"));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calls.length).toBe(0);
    } finally {
      client.disconnect();
    }
  });

  test("ignores tool-call that arrives before any auth-ok", async () => {
    const token = randomNonce(32);
    installFakeWebSocket(token, "no-auth-ok");
    const calls: unknown[] = [];
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: "ws://127.0.0.1:47100", authToken: token },
      {
        onToolCall: (...args) => calls.push(args),
        onStatus: (status) => statuses.push(status),
      },
    );
    try {
      client.connect();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(calls.length).toBe(0);
      expect(statuses).not.toContain("connected");
    } finally {
      client.disconnect();
    }
  });

  test("rejects a non-loopback serverUrl without connecting", async () => {
    const token = randomNonce(32);
    const { sockets } = installFakeWebSocket(token, "valid");
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: "ws://192.0.2.1:47100", authToken: token },
      { onToolCall: () => {}, onStatus: (status) => statuses.push(status) },
    );
    client.connect();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(statuses).toContain("auth-failed");
    expect(sockets.length).toBe(0);
    expect(client.isOpen).toBe(false);
    client.disconnect();
  });

  test("classifyTarget returns the server's suggestion when llm support is advertised", async () => {
    const token = randomNonce(32);
    installFakeWebSocket(token, "llm");
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: "ws://127.0.0.1:47100", authToken: token },
      { onToolCall: () => {}, onStatus: (status) => statuses.push(status) },
    );
    try {
      client.connect();
      await waitFor(() => statuses.includes("connected"));
      expect(client.llmEnabled).toBe(true);
      const suggestion = await client.classifyTarget({
        origin: "https://shop.example",
        role: "button",
        name: "Continue",
        visibleText: "Continue",
        sectionLabel: "Delete account",
      });
      expect(suggestion).toEqual({ risk: "commit", reason: "fake suggestion" });
    } finally {
      client.disconnect();
    }
  });

  test("classifyTarget returns undefined when the server has no LLM classifier", async () => {
    const token = randomNonce(32);
    installFakeWebSocket(token, "valid");
    const statuses: string[] = [];
    const client = new WsClient(
      { serverUrl: "ws://127.0.0.1:47100", authToken: token },
      { onToolCall: () => {}, onStatus: (status) => statuses.push(status) },
    );
    try {
      client.connect();
      await waitFor(() => statuses.includes("connected"));
      expect(client.llmEnabled).toBe(false);
      expect(await client.classifyTarget({ role: "button", name: "Continue", visibleText: "Continue" })).toBeUndefined();
    } finally {
      client.disconnect();
    }
  });
});
