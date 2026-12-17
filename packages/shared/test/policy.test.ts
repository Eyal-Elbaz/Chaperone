import { describe, expect, test } from "bun:test";
import { evaluatePolicy, makeGrant } from "../src/policy";
import { DEFAULT_POLICY } from "../src/policy-schema";
import type { OriginPolicy, PolicyConfig, RiskClass } from "../src/types";

const ORIGIN = "https://example.com";

function policyWith(originPolicy: { mode: OriginPolicy["mode"]; allowCommit?: boolean }, overrides: Partial<PolicyConfig> = {}): PolicyConfig {
  return {
    ...DEFAULT_POLICY,
    defaultOrigin: { mode: "read-only", allowCommit: false },
    origins: { [ORIGIN]: { mode: originPolicy.mode, allowCommit: originPolicy.allowCommit ?? false } },
    ...overrides,
  };
}

interface Case {
  name: string;
  mode: OriginPolicy["mode"];
  allowCommit?: boolean;
  risk: RiskClass;
  expect: "allow" | "deny" | "ask";
  code: string;
}

const cases: Case[] = [
  { name: "blocked origin denies reads", mode: "block", risk: "read", expect: "deny", code: "origin-blocked" },
  { name: "blocked origin denies clicks", mode: "block", risk: "interact", expect: "deny", code: "origin-blocked" },
  { name: "read-only allows reads", mode: "read-only", risk: "read", expect: "allow", code: "read-allow" },
  { name: "read-only denies clicks", mode: "read-only", risk: "interact", expect: "deny", code: "read-only" },
  { name: "read-only denies typing", mode: "read-only", risk: "write", expect: "deny", code: "read-only" },
  { name: "read-only denies commits", mode: "read-only", risk: "commit", expect: "deny", code: "read-only" },
  { name: "read-only asks for navigation", mode: "read-only", risk: "navigation", expect: "ask", code: "navigation-approval" },
  { name: "ask asks for clicks", mode: "ask", risk: "interact", expect: "ask", code: "origin-ask" },
  { name: "ask asks for typing", mode: "ask", risk: "write", expect: "ask", code: "origin-ask" },
  { name: "ask asks for commits even without allowCommit", mode: "ask", risk: "commit", expect: "ask", code: "commit-approval" },
  { name: "ask asks for navigation", mode: "ask", risk: "navigation", expect: "ask", code: "navigation-approval" },
  { name: "ask allows reads", mode: "ask", risk: "read", expect: "allow", code: "read-allow" },
  { name: "allow permits clicks", mode: "allow", risk: "interact", expect: "allow", code: "origin-allow" },
  { name: "allow permits typing", mode: "allow", risk: "write", expect: "allow", code: "origin-allow" },
  { name: "allow still holds commits without allowCommit", mode: "allow", risk: "commit", expect: "ask", code: "commit-allow-requires-commit-permission" },
  { name: "allow with allowCommit permits commits", mode: "allow", allowCommit: true, risk: "commit", expect: "allow", code: "commit-allow" },
  { name: "allow permits navigation", mode: "allow", risk: "navigation", expect: "allow", code: "navigation-allow" },
];

describe("evaluatePolicy", () => {
  for (const testCase of cases) {
    test(testCase.name, () => {
      const outcome = evaluatePolicy({
        origin: ORIGIN,
        risk: testCase.risk,
        policy: policyWith({ mode: testCase.mode, allowCommit: testCase.allowCommit ?? false }),
      });
      expect(outcome.decision).toBe(testCase.expect);
      expect(outcome.code).toBe(testCase.code);
    });
  }

  test("unknown origins fall back to the default policy", () => {
    const policy = policyWith({ mode: "allow" });
    const outcome = evaluatePolicy({ origin: "https://unknown.test", risk: "interact", policy });
    expect(outcome.decision).toBe("deny");
  });

  test("an active grant upgrades ask to allow", () => {
    const now = Date.now();
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "interact",
      policy: policyWith({ mode: "ask" }),
      grants: [makeGrant(ORIGIN, "interact", 10, now)],
      now,
    });
    expect(outcome.decision).toBe("allow");
    expect(outcome.code).toBe("grant-allow");
  });

  test("an expired grant is ignored", () => {
    const now = Date.now();
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "interact",
      policy: policyWith({ mode: "ask" }),
      grants: [makeGrant(ORIGIN, "interact", 10, now - 20 * 60_000)],
      now,
    });
    expect(outcome.decision).toBe("ask");
  });

  test("a grant does not cover a different risk class", () => {
    const now = Date.now();
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "write",
      policy: policyWith({ mode: "ask" }),
      grants: [makeGrant(ORIGIN, "interact", 10, now)],
      now,
    });
    expect(outcome.decision).toBe("ask");
  });

  test("a commit grant never pre-approves commit", () => {
    const now = Date.now();
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "commit",
      policy: policyWith({ mode: "allow" }),
      grants: [makeGrant(ORIGIN, "commit", 5, now)],
      now,
    });
    expect(outcome.decision).toBe("ask");
  });

  test("navigation is judged against the destination origin", () => {
    const policy = {
      ...DEFAULT_POLICY,
      defaultOrigin: { mode: "read-only" as const, allowCommit: false },
      origins: { "https://blocked.test": { mode: "block" as const, allowCommit: false } },
    };
    const blocked = evaluatePolicy({
      origin: ORIGIN,
      risk: "navigation",
      policy,
      navigationTarget: "https://blocked.test",
    });
    expect(blocked.decision).toBe("deny");
    const allowed = evaluatePolicy({
      origin: ORIGIN,
      risk: "navigation",
      policy,
      navigationTarget: "https://elsewhere.test",
    });
    expect(allowed.decision).toBe("allow");
  });

  test("taint applies to navigation to a different origin", () => {
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "navigation",
      policy: policyWith({ mode: "allow" }),
      taint: { sourceOrigins: [ORIGIN] },
      navigationTarget: "https://other.test",
    });
    expect(outcome.decision).toBe("ask");
    expect(outcome.code).toBe("taint-approval");
  });

  test("navigation back to the tainted origin does not need approval", () => {
    const outcome = evaluatePolicy({
      origin: "https://other.test",
      risk: "navigation",
      policy: policyWith({ mode: "allow" }),
      taint: { sourceOrigins: [ORIGIN] },
      navigationTarget: ORIGIN,
    });
    expect(outcome.decision).toBe("allow");
  });

  test("cross-origin taint forces approval for a commit", () => {
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "commit",
      policy: policyWith({ mode: "allow", allowCommit: true }),
      taint: { sourceOrigins: ["https://other.test"] },
    });
    expect(outcome.decision).toBe("ask");
    expect(outcome.code).toBe("taint-approval");
  });

  test("same-origin content does not taint", () => {
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "interact",
      policy: policyWith({ mode: "allow" }),
      taint: { sourceOrigins: [ORIGIN] },
    });
    expect(outcome.decision).toBe("allow");
  });

  test("taint does not downgrade reads", () => {
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "read",
      policy: policyWith({ mode: "read-only" }),
      taint: { sourceOrigins: ["https://other.test"] },
    });
    expect(outcome.decision).toBe("allow");
  });

  test("read-only deny is evaluated before taint", () => {
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "write",
      policy: policyWith({ mode: "read-only" }),
      taint: { sourceOrigins: ["https://other.test"] },
    });
    expect(outcome.decision).toBe("deny");
    expect(outcome.code).toBe("read-only");
  });

  test("read-only deny beats taint for navigation too", () => {
    const policy = {
      ...DEFAULT_POLICY,
      defaultOrigin: { mode: "read-only" as const, allowCommit: false },
      origins: { "https://other.test": { mode: "block" as const, allowCommit: false } },
    };
    const blocked = evaluatePolicy({
      origin: ORIGIN,
      risk: "navigation",
      policy,
      taint: { sourceOrigins: ["https://other.test"] },
      navigationTarget: "https://other.test",
    });
    expect(blocked.decision).toBe("deny");
    expect(blocked.code).toBe("origin-blocked");
  });

  test("default policy asks for same-origin navigation to an unseen link", () => {
    // ORIGIN is not listed in the default policy, so its mode is read-only.
    const outcome = evaluatePolicy({
      origin: "https://unseen.test",
      risk: "navigation",
      policy: DEFAULT_POLICY,
    });
    expect(outcome.decision).toBe("ask");
    expect(outcome.code).toBe("navigation-approval");
  });

  test("default policy still allows navigating to a read-only destination", () => {
    const outcome = evaluatePolicy({
      origin: "https://unseen.test",
      risk: "navigation",
      policy: DEFAULT_POLICY,
      navigationTarget: "https://elsewhere.test",
    });
    expect(outcome.decision).toBe("allow");
    expect(outcome.code).toBe("navigation-allow");
  });

  test("an allow-mode origin permits same-origin navigation to unseen links", () => {
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "navigation",
      policy: policyWith({ mode: "allow" }),
    });
    expect(outcome.decision).toBe("allow");
    expect(outcome.code).toBe("navigation-allow");
  });
});
