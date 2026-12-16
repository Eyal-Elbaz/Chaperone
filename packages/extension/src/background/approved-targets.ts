import type { RefFingerprint } from "../content/dom";

/**
 * Fingerprints the background has verified and the user approved, keyed by
 * tab and ref. The action call must match this record; a fingerprint supplied
 * by the agent in its request is never trusted.
 */
const approved = new Map<string, RefFingerprint>();

function key(tabId: number, ref: string): string {
  return `${tabId}:${ref}`;
}

export function recordApproved(tabId: number, ref: string, fingerprint: RefFingerprint): void {
  approved.set(key(tabId, ref), fingerprint);
}

export function approvedFingerprint(tabId: number, ref: string): RefFingerprint | undefined {
  return approved.get(key(tabId, ref));
}

export function clearApproved(tabId: number, ref?: string): void {
  if (ref !== undefined) {
    approved.delete(key(tabId, ref));
    return;
  }
  for (const stored of approved.keys()) {
    if (stored.startsWith(`${tabId}:`)) approved.delete(stored);
  }
}

/**
 * Removes any fingerprint-shaped fields an agent put in its request args, so
 * they can never be mistaken for the background's own record.
 */
export function stripAgentFingerprint(args: Record<string, unknown>): Record<string, unknown> {
  const { expected, fingerprint, nodeId, ...rest } = args;
  void expected;
  void fingerprint;
  void nodeId;
  return rest;
}
