import { describe, expect, test } from "bun:test";
import {
  approvedFingerprint,
  clearApproved,
  recordApproved,
  stripAgentFingerprint,
} from "../src/background/approved-targets";
import type { RefFingerprint } from "../src/content/dom";

const fingerprint: RefFingerprint = {
  ref: "e1",
  nodeId: 42,
  tag: "button",
  role: "button",
  name: "Delete account",
  visibleText: "Delete account",
  formAction: "",
};

describe("approved-targets", () => {
  test("the background's record is what an action reads", () => {
    recordApproved(1, "e1", fingerprint);
    expect(approvedFingerprint(1, "e1")).toEqual(fingerprint);
  });

  test("records are scoped by tab and ref", () => {
    recordApproved(1, "e1", fingerprint);
    expect(approvedFingerprint(2, "e1")).toBeUndefined();
    expect(approvedFingerprint(1, "e2")).toBeUndefined();
  });

  test("a record can be cleared for one ref or a whole tab", () => {
    recordApproved(1, "e1", fingerprint);
    recordApproved(1, "e2", { ...fingerprint, ref: "e2" });
    clearApproved(1, "e1");
    expect(approvedFingerprint(1, "e1")).toBeUndefined();
    expect(approvedFingerprint(1, "e2")).toBeDefined();
    clearApproved(1);
    expect(approvedFingerprint(1, "e2")).toBeUndefined();
  });

  const forgedCases: Array<{ name: string; args: Record<string, unknown> }> = [
    { name: "expected", args: { ref: "e1", expected: fingerprint } },
    { name: "fingerprint", args: { ref: "e1", fingerprint } },
    { name: "nodeId", args: { ref: "e1", nodeId: 42 } },
    {
      name: "all of them at once",
      args: { ref: "e1", expected: fingerprint, fingerprint, nodeId: 42, reason: "save" },
    },
  ];
  for (const testCase of forgedCases) {
    test(`agent-supplied ${testCase.name} is stripped`, () => {
      const stripped = stripAgentFingerprint(testCase.args);
      expect(stripped.expected).toBeUndefined();
      expect(stripped.fingerprint).toBeUndefined();
      expect(stripped.nodeId).toBeUndefined();
      // Legitimate arguments survive.
      expect(stripped.ref).toBe("e1");
    });
  }
});
