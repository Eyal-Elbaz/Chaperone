import type { ApprovalRequest, ApprovalResponse } from "@chaperone/shared";

export interface ApprovalDecision {
  approved: boolean;
  grantMinutes?: number;
  /** True when the request expired without the user answering. */
  timedOut?: boolean;
  /** True when the user asked for the target label to be treated as commit. */
  markAsCommit?: boolean;
}

interface PendingApproval {
  request: ApprovalRequest;
  resolve: (decision: ApprovalDecision) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, PendingApproval>();

const APPROVAL_TIMEOUT_CAP_MS = 5 * 60_000;

let forward: (request: ApprovalRequest) => void = () => {};

export function setApprovalForwarder(fn: (request: ApprovalRequest) => void): void {
  forward = fn;
}

export function requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
  return new Promise((resolve) => {
    const timeoutMs = Math.min(Math.max(request.timeoutMs, 1000), APPROVAL_TIMEOUT_CAP_MS);
    const timer = setTimeout(() => {
      pending.delete(request.id);
      notifyPanel();
      resolve({ approved: false, timedOut: true });
    }, timeoutMs);
    pending.set(request.id, { request, resolve, timer });
    notifyPanel();
    forward(request);
  });
}

export function resolveApproval(response: ApprovalResponse): void {
  const entry = pending.get(response.id);
  if (!entry) return;
  clearTimeout(entry.timer);
  pending.delete(response.id);
  notifyPanel();
  entry.resolve({ approved: response.approved, grantMinutes: response.grantMinutes, markAsCommit: response.markAsCommit });
}

export function pendingApprovals(): ApprovalRequest[] {
  return [...pending.values()].map((entry) => entry.request);
}

export function cancelAllApprovals(): void {
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer);
    entry.resolve({ approved: false });
    pending.delete(id);
  }
  notifyPanel();
}

function notifyPanel(): void {
  void chrome.runtime
    .sendMessage({ type: "chaperone:approvals-changed", approvals: pendingApprovals() })
    .catch(() => {
      // No side panel open; it will fetch the pending list when it opens.
    });
}
