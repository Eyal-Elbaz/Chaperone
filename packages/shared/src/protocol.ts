import type {
  ApprovalRequest,
  ApprovalResponse,
  AttachedTabInfo,
  LlmTarget,
  RiskClass,
} from "./types";

export const PROTOCOL_VERSION = 1;

export type ClientToServerMessage =
  | { type: "hello"; protocol: typeof PROTOCOL_VERSION; role: "extension"; version: string }
  | { type: "auth-response"; challengeId: string; response: string; clientNonce: string }
  | { type: "tabs-updated"; tabs: AttachedTabInfo[] }
  | { type: "tool-result"; requestId: string; ok: true; data: unknown }
  | { type: "tool-result"; requestId: string; ok: false; error: { code: string; message: string } }
  | { type: "approval-request"; request: ApprovalRequest }
  | { type: "approval-resolved"; id: string; approved: boolean }
  | { type: "kill-switch"; detached: number[] }
  | { type: "llm-classify-request"; requestId: string; target: LlmTarget }
  | { type: "pong" };

export type ServerToClientMessage =
  | { type: "challenge"; challengeId: string; challenge: string }
  | { type: "auth-ok"; sessionId: string; proof: string; llm: boolean }
  | { type: "auth-failed"; reason: string }
  | { type: "tool-call"; requestId: string; tool: string; args: Record<string, unknown> }
  | {
      type: "llm-classify-response";
      requestId: string;
      ok: boolean;
      risk?: RiskClass;
      reason?: string;
      error?: string;
    }
  | { type: "ping" }
  | { type: "error"; code: string; message: string };

export interface ToolError {
  code: string;
  message: string;
}

export interface ToolMeta {
  origin: string;
  risk: RiskClass;
  decision: "allow" | "deny" | "ask";
  approver: "policy" | "user" | "none";
}

export interface ToolResultData {
  meta: ToolMeta;
  result: unknown;
}

export const CLOSE_AUTH_FAILED = 4401;
export const CLOSE_BAD_ORIGIN = 4403;
export const CLOSE_PROTOCOL = 4400;
export const CLOSE_REPLACED = 4409;
export const CLOSE_MESSAGE_TOO_BIG = 1009;

export interface AuditDecision {
  decision: "allow" | "deny" | "ask" | "timeout";
  risk: RiskClass;
}

export function isClientMessage(value: unknown): value is ClientToServerMessage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const type = (value as { type?: unknown }).type;
  return typeof type === "string" && type.length > 0;
}
