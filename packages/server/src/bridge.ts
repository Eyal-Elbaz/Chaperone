import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import {
  CLOSE_AUTH_FAILED,
  CLOSE_BAD_ORIGIN,
  CLOSE_MESSAGE_TOO_BIG,
  CLOSE_PROTOCOL,
  CLOSE_REPLACED,
  PROTOCOL_VERSION,
  challengeMessage,
  computeChallengeResponse,
  computeServerProof,
  hmacSha256Base64Url,
  isClientMessage,
  safeEqual,
  verifyChallengeResponse,
  type ApprovalRequest,
  type AttachedTabInfo,
  type ClientToServerMessage,
  type LlmTarget,
} from "@chaperone/shared";
import type { LlmClassifier } from "./llm-classifier";

export interface BridgeOptions {
  port: number;
  token: string;
  host?: string;
  allowedOrigin?: (origin: string | undefined) => boolean;
  requestTimeoutMs?: number;
  authTimeoutMs?: number;
  maxPayload?: number;
  logger?: (line: string) => void;
  llmClassifier?: LlmClassifier;
}

export type ToolCallOutcome =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string } };

export class BridgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface PendingCall {
  resolve: (outcome: ToolCallOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface BridgeEvents {
  tabs: (tabs: AttachedTabInfo[]) => void;
  approvalRequest: (request: ApprovalRequest) => void;
  approvalResolved: (id: string, approved: boolean) => void;
  killSwitch: (detached: number[]) => void;
  connected: () => void;
  disconnected: () => void;
}

export function defaultOriginCheck(origin: string | undefined): boolean {
  const configured = process.env.CHAPERONE_EXTENSION_ORIGIN;
  if (configured) return origin === configured;
  return typeof origin === "string" && origin.startsWith("chrome-extension://");
}

function rawByteLength(raw: unknown): number {
  if (typeof raw === "string") return Buffer.byteLength(raw);
  if (Array.isArray(raw)) return raw.reduce((sum, part) => sum + rawByteLength(part), 0);
  if (raw instanceof ArrayBuffer) return raw.byteLength;
  if (ArrayBuffer.isView(raw)) return raw.byteLength;
  return 0;
}

export class Bridge extends EventEmitter {
  private wss?: WebSocketServer;
  // Set only once a connection has proven knowledge of the token.
  private socket?: WebSocket;
  private pending = new Map<string, PendingCall>();
  private tabs: AttachedTabInfo[] = [];
  private readonly requestTimeoutMs: number;
  private readonly allowedOrigin: (origin: string | undefined) => boolean;
  private readonly logger: (line: string) => void;

  constructor(private readonly options: BridgeOptions) {
    super();
    this.requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
    this.allowedOrigin = options.allowedOrigin ?? defaultOriginCheck;
    this.logger = options.logger ?? (() => {});
  }

  get listening(): boolean {
    return this.wss !== undefined;
  }

  get connected(): boolean {
    return this.socket !== undefined;
  }

  get attachedTabs(): AttachedTabInfo[] {
    return [...this.tabs];
  }

  async start(port = this.options.port): Promise<number> {
    const host = this.options.host ?? "127.0.0.1";
    this.wss = new WebSocketServer({ host, port, maxPayload: this.options.maxPayload ?? 1_048_576 });
    await new Promise<void>((resolve, reject) => {
      this.wss!.once("listening", resolve);
      this.wss!.once("error", reject);
    });
    this.wss.on("connection", (socket, request) => this.handleConnection(socket, request.headers.origin));
    const address = this.wss.address();
    return typeof address === "object" && address ? address.port : port;
  }

  async stop(): Promise<void> {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: { code: "server-shutdown", message: "Server is shutting down." } });
      this.pending.delete(id);
    }
    this.socket?.close(1001, "server shutdown");
    this.socket = undefined;
    await new Promise<void>((resolve) => {
      if (!this.wss) return resolve();
      this.wss.close(() => resolve());
    });
    this.wss = undefined;
  }

  async callTool(tool: string, args: Record<string, unknown>): Promise<ToolCallOutcome> {
    if (!this.socket) {
      throw new BridgeError("extension-not-connected", "The Chaperone extension is not connected.");
    }
    const requestId = randomUUID();
    return new Promise<ToolCallOutcome>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve({ ok: false, error: { code: "timeout", message: `No response for ${tool} within ${this.requestTimeoutMs}ms.` } });
      }, this.requestTimeoutMs);
      this.pending.set(requestId, { resolve, timer });
      this.socket!.send(JSON.stringify({ type: "tool-call", requestId, tool, args }));
    });
  }

  private handleConnection(socket: WebSocket, origin: string | undefined): void {
    if (!this.allowedOrigin(origin)) {
      this.logger(`rejected websocket connection from origin ${origin ?? "(none)"}`);
      socket.close(CLOSE_BAD_ORIGIN, "origin not allowed");
      return;
    }
    const authTimeoutMs = this.options.authTimeoutMs ?? 5_000;
    let authTimer: ReturnType<typeof setTimeout> | undefined;
    const authState = {
      challengeId: randomUUID(),
      challenge: randomUUID() + randomUUID(),
      helloSeen: false,
      authed: false,
      clearAuthTimer: () => {
        if (authTimer !== undefined) clearTimeout(authTimer);
        authTimer = undefined;
      },
    };
    authTimer = setTimeout(() => {
      if (!authState.authed) {
        this.logger("closing unauthenticated connection after auth timeout");
        socket.close(CLOSE_AUTH_FAILED, "auth timeout");
      }
    }, authTimeoutMs);

    const maxPayload = this.options.maxPayload ?? 1_048_576;
    socket.on("message", (raw) => {
      // ws enforces maxPayload on Node; this explicit check keeps the limit
      // effective on runtimes that shim the WebSocket implementation.
      if (rawByteLength(raw) > maxPayload) {
        this.logger("closing connection: frame exceeds maxPayload");
        socket.close(CLOSE_MESSAGE_TOO_BIG, "message too big");
        return;
      }
      void this.handleMessage(socket, raw.toString(), authState).catch((error: unknown) => {
        this.logger(`message handling failed: ${error instanceof Error ? error.message : String(error)}`);
        socket.close(CLOSE_PROTOCOL, "message handling error");
      });
    });
    socket.on("close", () => {
      authState.clearAuthTimer();
      if (this.socket === socket) {
        this.socket = undefined;
        this.tabs = [];
        this.failAllPending("extension-disconnected", "The extension disconnected.");
        this.emit("tabs", this.tabs);
        this.emit("disconnected");
      }
    });
    socket.on("error", (error) => this.logger(`websocket error: ${error.message}`));
    socket.send(JSON.stringify({ type: "challenge", challengeId: authState.challengeId, challenge: authState.challenge }));
  }

  private async handleMessage(
    socket: WebSocket,
    raw: string,
    state: {
      challengeId: string;
      challenge: string;
      helloSeen: boolean;
      authed: boolean;
      clearAuthTimer: () => void;
    },
  ): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      socket.close(CLOSE_PROTOCOL, "invalid json");
      return;
    }
    if (!isClientMessage(parsed)) {
      socket.close(CLOSE_PROTOCOL, "invalid message");
      return;
    }
    const message = parsed;

    if (!state.authed) {
      if (message.type === "hello") {
        if (message.protocol !== PROTOCOL_VERSION) {
          socket.close(CLOSE_PROTOCOL, "protocol version mismatch");
          return;
        }
        state.helloSeen = true;
        return;
      }
      if (message.type === "auth-response") {
        if (!state.helloSeen || message.challengeId !== state.challengeId) {
          socket.close(CLOSE_AUTH_FAILED, "unexpected auth response");
          return;
        }
        if (typeof message.clientNonce !== "string" || message.clientNonce.length < 16) {
          this.logger("extension auth response missing a client nonce");
          socket.close(CLOSE_AUTH_FAILED, "missing client nonce");
          return;
        }
        const valid = await verifyChallengeResponse(this.options.token, state.challenge, message.response);
        if (!valid) {
          this.logger("extension failed HMAC authentication");
          socket.send(JSON.stringify({ type: "auth-failed", reason: "invalid response" }));
          socket.close(CLOSE_AUTH_FAILED, "auth failed");
          return;
        }
        // Only an authenticated connection may displace the current one, so
        // an unauthenticated local process cannot kick the real extension.
        const previous = this.socket;
        if (previous && previous !== socket) {
          this.logger("replacing existing extension connection");
          previous.close(CLOSE_REPLACED, "replaced by a new connection");
          this.failAllPending("extension-replaced", "A new extension connection replaced the old one.");
        }
        this.socket = socket;
        state.authed = true;
        state.clearAuthTimer();
        // Prove our own knowledge of the token over the extension's nonce, so
        // a look-alike local server cannot impersonate the bridge.
        const proof = await computeServerProof(this.options.token, message.clientNonce);
        socket.send(
          JSON.stringify({
            type: "auth-ok",
            sessionId: randomUUID(),
            proof,
            llm: this.options.llmClassifier !== undefined,
          }),
        );
        this.emit("connected");
        return;
      }
      socket.close(CLOSE_AUTH_FAILED, "authenticate first");
      return;
    }

    switch (message.type) {
      case "tabs-updated":
        this.tabs = message.tabs;
        this.emit("tabs", this.tabs);
        break;
      case "tool-result": {
        const pending = this.pending.get(message.requestId);
        if (!pending) break;
        clearTimeout(pending.timer);
        this.pending.delete(message.requestId);
        pending.resolve(message.ok ? { ok: true, data: message.data } : { ok: false, error: message.error });
        break;
      }
      case "approval-request":
        this.emit("approvalRequest", message.request);
        break;
      case "approval-resolved":
        this.emit("approvalResolved", message.id, message.approved);
        break;
      case "kill-switch":
        this.emit("killSwitch", message.detached);
        break;
      case "llm-classify-request":
        if (typeof message.requestId === "string" && message.target && typeof message.target === "object") {
          void this.handleLlmClassification(socket, message.requestId, message.target);
        }
        break;
      case "pong":
        break;
      default:
        break;
    }
  }

  private async handleLlmClassification(socket: WebSocket, requestId: string, target: LlmTarget): Promise<void> {
    const classifier = this.options.llmClassifier;
    const reply = (payload: Record<string, unknown>) =>
      socket.send(JSON.stringify({ type: "llm-classify-response", requestId, ...payload }));
    if (!classifier) {
      reply({ ok: false, error: "llm-disabled" });
      return;
    }
    try {
      const result = await classifier(target);
      if (result) reply({ ok: true, risk: result.risk, reason: result.reason });
      else reply({ ok: false, error: "llm-unavailable" });
    } catch {
      reply({ ok: false, error: "llm-error" });
    }
  }

  private failAllPending(code: string, message: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: { code, message } });
      this.pending.delete(id);
    }
  }
}

export async function computeClientResponse(token: string, challenge: string): Promise<string> {
  return computeChallengeResponse(token, challenge);
}

export async function debugSign(token: string, message: string): Promise<string> {
  return hmacSha256Base64Url(token, message);
}

export { challengeMessage, safeEqual };
