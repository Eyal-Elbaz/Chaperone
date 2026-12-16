import { describe, expect, test } from "bun:test";
import { evaluatePolicy, makeGrant } from "../src/policy";
import { DEFAULT_POLICY } from "../src/policy-schema";

const ORIGIN = "https://example.com";

const policy = {
  ...DEFAULT_POLICY,
  defaultOrigin: { mode: "allow" as const, allowCommit: false },
  origins: { [ORIGIN]: { mode: "allow" as const, allowCommit: false } },
};

describe("commit is never grant-able", () => {
  test("a commit grant in storage is ignored", () => {
    const now = Date.now();
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "commit",
      policy,
      grants: [makeGrant(ORIGIN, "commit", 30, now)],
      now,
    });
    expect(outcome.decision).toBe("ask");
  });

  test("a grant for another class never covers commit", () => {
    const now = Date.now();
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "commit",
      policy,
      grants: [makeGrant(ORIGIN, "write", 30, now), makeGrant(ORIGIN, "interact", 30, now)],
      now,
    });
    expect(outcome.decision).toBe("ask");
  });

  test("allowCommit alone still allows commit", () => {
    const outcome = evaluatePolicy({
      origin: ORIGIN,
      risk: "commit",
      policy: { ...policy, origins: { [ORIGIN]: { mode: "allow", allowCommit: true } } },
    });
    expect(outcome.decision).toBe("allow");
  });
});
