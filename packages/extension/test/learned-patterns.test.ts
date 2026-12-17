import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { DEFAULT_POLICY } from "@chaperone/shared";
import { classifyElement } from "@chaperone/shared";
import { acquireChrome } from "./support/chrome-lock";

interface FakeArea {
  data: Map<string, unknown>;
  get(key: string): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

function fakeArea(): FakeArea {
  const data = new Map<string, unknown>();
  return {
    data,
    get: async (key) => (data.has(key) ? { [key]: data.get(key) } : {}),
    set: async (values) => {
      for (const [key, value] of Object.entries(values)) data.set(key, value);
    },
    remove: async (key) => {
      data.delete(key);
    },
  };
}

let session: FakeArea;
let local: FakeArea;
let releaseChrome: (() => void) | undefined;

beforeEach(async () => {
  session = fakeArea();
  local = fakeArea();
  releaseChrome = await acquireChrome({ storage: { session, local } });
});

afterEach(() => {
  releaseChrome?.();
  releaseChrome = undefined;
});

describe("learned commit patterns", () => {
  test("addCommitPattern appends and persists the label", async () => {
    const { addCommitPattern, loadPolicy, savePolicy } = await import("../src/background/policy-state");
    await savePolicy(structuredClone(DEFAULT_POLICY));
    expect(await addCommitPattern("Zap account")).toBe(true);
    const policy = await loadPolicy();
    expect(policy.patterns.commit).toContain("Zap account");
  });

  test("addCommitPattern dedupes case-insensitively and ignores junk", async () => {
    const { addCommitPattern, loadPolicy, savePolicy } = await import("../src/background/policy-state");
    await savePolicy(structuredClone(DEFAULT_POLICY));
    expect(await addCommitPattern("Zap account")).toBe(true);
    expect(await addCommitPattern("  zap   ACCOUNT ")).toBe(false);
    expect(await addCommitPattern("")).toBe(false);
    expect(await addCommitPattern("x")).toBe(false);
    expect(await addCommitPattern("x".repeat(200))).toBe(false);
    const policy = await loadPolicy();
    expect(policy.patterns.commit.filter((entry) => entry.toLowerCase() === "zap account").length).toBe(1);
  });

  test("a learned pattern makes the same label classify as commit", async () => {
    const { addCommitPattern, loadPolicy, savePolicy } = await import("../src/background/policy-state");
    await savePolicy(structuredClone(DEFAULT_POLICY));
    const before = classifyElement({
      signals: { tagName: "button", role: "button", inputType: "button", accessibleName: "Zap account" },
      patterns: (await loadPolicy()).patterns,
      currentOrigin: "https://shop.example",
    });
    expect(before.risk).toBe("interact");
    await addCommitPattern("Zap account");
    const after = classifyElement({
      signals: { tagName: "button", role: "button", inputType: "button", accessibleName: "Zap account" },
      patterns: (await loadPolicy()).patterns,
      currentOrigin: "https://shop.example",
    });
    expect(after.risk).toBe("commit");
  });
});
