import { describe, expect, test } from "bun:test";
import type { ApprovalRequest, RiskClass } from "@chaperone/shared";
import { groupApprovals, isBatchable } from "../src/ui/approval-groups";

let seq = 0;
function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  seq += 1;
  return {
    id: `req-${seq}`,
    origin: "https://shop.example",
    risk: "interact" as RiskClass,
    action: "click e1",
    targetLabel: "Show details",
    reason: "do the thing",
    requestedAt: 1000 + seq,
    timeoutMs: 60_000,
    grantMinutes: 10,
    ...overrides,
  };
}

describe("groupApprovals", () => {
  test("groups requests by origin and risk, preserving order", () => {
    const a = request({ origin: "https://a.test", risk: "interact" });
    const b = request({ origin: "https://b.test", risk: "interact" });
    const c = request({ origin: "https://a.test", risk: "interact" });
    const d = request({ origin: "https://a.test", risk: "write" });
    const groups = groupApprovals([a, b, c, d]);
    expect(groups.length).toBe(3);
    expect(groups[0]!.key).toBe("https://a.test\u0000interact");
    expect(groups[0]!.requests).toEqual([a, c]);
    expect(groups[1]!.origin).toBe("https://b.test");
    expect(groups[1]!.requests).toEqual([b]);
    expect(groups[2]!.key).toBe("https://a.test\u0000write");
    expect(groups[2]!.requests).toEqual([d]);
  });

  test("an empty list produces no groups", () => {
    expect(groupApprovals([])).toEqual([]);
  });

  test("each group exposes origin and risk", () => {
    const groups = groupApprovals([request({ origin: "https://x.test", risk: "write" })]);
    expect(groups[0]!.origin).toBe("https://x.test");
    expect(groups[0]!.risk).toBe("write");
    expect(groups[0]!.requests.length).toBe(1);
  });
});

describe("isBatchable", () => {
  test("a single request is not batchable", () => {
    const [group] = groupApprovals([request({ risk: "interact" })]);
    expect(isBatchable(group!)).toBe(false);
  });

  test("two or more interact requests on one origin are batchable", () => {
    const group = groupApprovals([
      request({ origin: "https://a.test", risk: "interact" }),
      request({ origin: "https://a.test", risk: "interact" }),
    ])[0]!;
    expect(isBatchable(group)).toBe(true);
  });

  test("two write requests on one origin are batchable", () => {
    const group = groupApprovals([
      request({ origin: "https://a.test", risk: "write" }),
      request({ origin: "https://a.test", risk: "write" }),
    ])[0]!;
    expect(isBatchable(group)).toBe(true);
  });

  test("commit requests are never batchable", () => {
    const group = groupApprovals([
      request({ origin: "https://a.test", risk: "commit" }),
      request({ origin: "https://a.test", risk: "commit" }),
    ])[0]!;
    expect(isBatchable(group)).toBe(false);
  });

  test("navigation requests are never batchable", () => {
    const group = groupApprovals([
      request({ origin: "https://a.test", risk: "navigation" }),
      request({ origin: "https://a.test", risk: "navigation" }),
    ])[0]!;
    expect(isBatchable(group)).toBe(false);
  });
});
