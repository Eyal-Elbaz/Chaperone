import {
  computeChallengeResponse,
  PROTOCOL_VERSION,
  type ApprovalRequest,
  type AttachedTabInfo,
  type ClientToServerMessage,
  type ServerToClientMessage,
} from "@chaperone/shared";

export interface ExtensionSettings {
  serverUrl: string;
  authToken: string;
}

export interface WsHandlers {
  onToolCall: (requestId: string, tool: string, args: Record<string, unknown>) => void;
  onApprovalResponse: (id: string, approved: boolean) => void;
  onStatus: (status: "connected" | "disconnected" | "auth-failed") => void;
}

const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000, 15_000];

export class WsClient {
  private socket?: WebSocket;
  private reconnectAttempt = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(
    private readonly settings: ExtensionSettings,
    private readonly handlers: WsHandlers,
  ) {}

  connect(): void {
    this.stopped = false;
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) return;
    if (!this.settings.authToken) {
      this.handlers.onStatus("auth-failed");
      return;
    }
    const socket = new WebSocket(this.settings.serverUrl);
    this.socket = socket;
    socket.onopen = () => {
      this.reconnectAttempt = 0;
      this.send({ type: "hello", protocol: PROTOCOL_VERSION, role: "extension", version: chrome.runtime.getManifest().version });
    };
    socket.onmessage = (event) => {
      void this.handleMessage(event.data as string);
    };
    socket.onclose = () => {
      if (this.socket === socket) this.socket = undefined;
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
  }

  get isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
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
    if (this.socket?.readyState === WebSocket.OPEN) {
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
        const response = await computeChallengeResponse(this.settings.authToken, message.challenge);
        this.send({ type: "auth-response", challengeId: message.challengeId, response });
        break;
      }
      case "auth-ok":
        this.handlers.onStatus("connected");
        break;
      case "auth-failed":
        this.handlers.onStatus("auth-failed");
        break;
      case "tool-call":
        this.handlers.onToolCall(message.requestId, message.tool, message.args);
        break;
      case "approval-response":
        this.handlers.onApprovalResponse(message.response.id, message.response.approved);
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
