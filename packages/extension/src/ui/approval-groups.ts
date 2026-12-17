import type { ApprovalRequest } from "@chaperone/shared";

export interface ApprovalGroup {
  key: string;
  origin: string;
  risk: ApprovalRequest["risk"];
  requests: ApprovalRequest[];
}

/**
 * Groups pending approval requests by origin and risk so related requests
 * (e.g. several clicks on the same site) can be reviewed together.
 */
export function groupApprovals(requests: ApprovalRequest[]): ApprovalGroup[] {
  const groups = new Map<string, ApprovalGroup>();
  for (const request of requests) {
    const key = `${request.origin}\u0000${request.risk}`;
    const existing = groups.get(key);
    if (existing) {
      existing.requests.push(request);
    } else {
      groups.set(key, { key, origin: request.origin, risk: request.risk, requests: [request] });
    }
  }
  return [...groups.values()];
}

/**
 * Only low-stakes classes can be approved as a batch. Commit and navigation
 * requests always stay one-by-one so the user reviews each high-risk target.
 */
export function isBatchable(group: ApprovalGroup): boolean {
  if (group.requests.length < 2) return false;
  return group.risk !== "commit" && group.risk !== "navigation";
}
