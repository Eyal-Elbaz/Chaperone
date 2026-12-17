import { chromeApi } from "./chrome-api";
import {
  computeChallengeResponse,
  PROTOCOL_VERSION,
  randomNonce,
  validateServerUrl,
  verifyServerProof,
  type ApprovalRequest,
  type AttachedTabInfo,
  type ClientToServerMessage,
  type LlmTarget,
  type RiskClass,
  type ServerToClientMessage,
} from "@chaperone/shared";

const LLM_REQUEST_TIMEOUT_MS = 4000;
const RISK_CLASSES: RiskClass[] = ["read", "interact", "write", "commit", "navigation"];
export interface ExtensionSettings {
  serverUrl: string;
  authToken: string;
}

export interface WsHandlers {
  onToolCall: (requestId: string, tool: string, args: Record<string, unknown>) => void;
  onStatus: (status: "connected" | "disconnected" | "auth-failed") => void;
}

const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000, 15_000];

function websocketImpl(): typeof WebSocket {
  return (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket;
}

export class WsClient {
  private socket?: WebSocket;
  private reconnectAttempt = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  // True only after the server has proven it knows the token over our nonce.
  private authenticated = false;
  private clientNonce?: string;
  private serverSupportsLlm = false;
  private llmPending = new Map<
    string,
    { resolve: (value: { risk: RiskClass; reason: string } | undefined) => void; timer: ReturnType<typeof setTimeout> }
  >();
  // Incoming messages are handled strictly in order so an auth-ok's async
  // verification always completes before a tool-call that follows it.
  private messageQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly settings: ExtensionSettings,
    private readonly handlers: WsHandlers,
  ) {}

  connect(): void {
    this.stopped = false;
    if (this.socket && this.socket.readyState <= websocketImpl().OPEN) return;
    if (!this.settings.authToken) {
      this.handlers.onStatus("auth-failed");
      return;
    }
    const urlCheck = validateServerUrl(this.settings.serverUrl);
    if (!urlCheck.ok) {
      this.handlers.onStatus("auth-failed");
      return;
    }
    this.authenticated = false;
    this.clientNonce = undefined;
    this.serverSupportsLlm = false;
    const socket = new (websocketImpl())(this.settings.serverUrl);
    this.socket = socket;
    socket.onopen = () => {
      this.reconnectAttempt = 0;
      this.send({ type: "hello", protocol: PROTOCOL_VERSION, role: "extension", version: chromeApi().runtime.getManifest().version });
    };
    socket.onmessage = (event) => {
      this.messageQueue = this.messageQueue.then(() => this.handleMessage(event.data as string)).catch(() => {});
    };
    socket.onclose = () => {
      if (this.socket === socket) this.socket = undefined;
      this.authenticated = false;
      this.clientNonce = undefined;
      this.serverSupportsLlm = false;
      this.failLlmPending();
      this.handlers.onStatus("disconnected");
      this.scheduleReconnect();
    };
    socket.onerror = () => {
      socket.close();
    };
  }

  disconnect(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.socket?.close();
    this.socket = undefined;
    this.serverSupportsLlm = false;
    this.failLlmPending();
  }

  get isOpen(): boolean {
    return this.socket?.readyState === websocketImpl().OPEN;
  }

  /** True when authenticated to a server that has an LLM classifier configured. */
  get llmEnabled(): boolean {
    return this.authenticated && this.serverSupportsLlm && this.isOpen;
  }

  /**
   * Asks the local server for an LLM classification suggestion. Returns
   * undefined whenever the feature is off, the call fails or it times out;
   * callers must treat the suggestion as an optional hint that can only
   * raise the deterministic risk.
   */
  classifyTarget(target: LlmTarget): Promise<{ risk: RiskClass; reason: string } | undefined> {
    if (!this.llmEnabled) return Promise.resolve(undefined);
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.llmPending.delete(requestId);
        resolve(undefined);
      }, LLM_REQUEST_TIMEOUT_MS);
      this.llmPending.set(requestId, { resolve, timer });
      this.send({ type: "llm-classify-request", requestId, target });
    });
  }

  private failLlmPending(): void {
    for (const [id, pending] of this.llmPending) {
      clearTimeout(pending.timer);
      pending.resolve(undefined);
      this.llmPending.delete(id);
    }
  }

  sendTabs(tabs: AttachedTabInfo[]): void {
    this.send({ type: "tabs-updated", tabs });
  }

  sendToolResult(requestId: string, ok: boolean, payload: unknown): void {
    if (ok) this.send({ type: "tool-result", requestId, ok: true, data: payload });
    else this.send({ type: "tool-result", requestId, ok: false, error: payload as { code: string; message: string } });
  }

  sendApprovalRequest(request: ApprovalRequest): void {
    this.send({ type: "approval-request", request });
  }

  private send(message: ClientToServerMessage): void {
    if (this.socket?.readyState === websocketImpl().OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }

  private async handleMessage(raw: string): Promise<void> {
    let message: ServerToClientMessage;
    try {
      message = JSON.parse(raw) as ServerToClientMessage;
    } catch {
      return;
    }
    switch (message.type) {
      case "challenge": {
        this.authenticated = false;
        this.clientNonce = randomNonce(32);
        const response = await computeChallengeResponse(this.settings.authToken, message.challenge);
        this.send({
          type: "auth-response",
          challengeId: message.challengeId,
          response,
          clientNonce: this.clientNonce,
        });
        break;
      }
      case "auth-ok": {
        const nonce = this.clientNonce;
        const proof = typeof message.proof === "string" ? message.proof : "";
        if (!nonce || !(await verifyServerProof(this.settings.authToken, nonce, proof))) {
          this.authenticated = false;
          this.handlers.onStatus("auth-failed");
          this.socket?.close();
          break;
        }
        this.authenticated = true;
        this.serverSupportsLlm = message.llm === true;
        this.handlers.onStatus("connected");
        break;
      }
      case "auth-failed":
        this.authenticated = false;
        this.serverSupportsLlm = false;
        this.handlers.onStatus("auth-failed");
        break;
      case "llm-classify-response": {
        const pending = this.llmPending.get(message.requestId);
        if (!pending) break;
        clearTimeout(pending.timer);
        this.llmPending.delete(message.requestId);
        if (message.ok && typeof message.risk === "string" && RISK_CLASSES.includes(message.risk)) {
          pending.resolve({
            risk: message.risk,
            reason: typeof message.reason === "string" ? message.reason : "",
          });
        } else {
          pending.resolve(undefined);
        }
        break;
      }
      case "tool-call":
        // Never act on tool calls until the server has proven it knows the
        // token; an impostor on the loopback port could otherwise drive us.
        if (!this.authenticated) break;
        this.handlers.onToolCall(message.requestId, message.tool, message.args);
        break;
      case "ping":
        this.send({ type: "pong" });
        break;
      default:
        break;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)]!;
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }
}
