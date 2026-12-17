import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { acquireChrome } from "./support/chrome-lock";

interface FakeArea {
  data: Map<string, unknown>;
  get(keys: string): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

function fakeArea(): FakeArea {
  const data = new Map<string, unknown>();
  return {
    data,
    get: async (key) => {
      await delay();
      return data.has(key) ? { [key]: data.get(key) } : {};
    },
    set: async (values) => {
      await delay();
      for (const [key, value] of Object.entries(values)) data.set(key, value);
    },
    remove: async (key) => {
      await delay();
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

describe("taint and grant updates are serialized", () => {
  test("two parallel addTaint calls keep both origins", async () => {
    const { addTaint, loadTaint } = await import("../src/background/policy-state");
    await Promise.all([addTaint("https://a.test"), addTaint("https://b.test")]);
    const taint = await loadTaint();
    expect([...taint].sort()).toEqual(["https://a.test", "https://b.test"]);
  });

  test("parallel snapshot-style taint writes from three origins all survive", async () => {
    const { addTaint, loadTaint } = await import("../src/background/policy-state");
    await Promise.all([addTaint("https://a.test"), addTaint("https://b.test"), addTaint("https://c.test")]);
    expect((await loadTaint()).length).toBe(3);
  });

  test("two parallel addGrant calls keep both grants", async () => {
    const { addGrant, loadGrants } = await import("../src/background/policy-state");
    await Promise.all([addGrant("https://a.test", "interact", 10), addGrant("https://b.test", "write", 10)]);
    const grants = await loadGrants();
    expect(grants.map((grant) => `${grant.origin}:${grant.risk}`).sort()).toEqual([
      "https://a.test:interact",
      "https://b.test:write",
    ]);
  });

  test("parallel addTaint and addGrant both survive", async () => {
    const { addGrant, addTaint, loadGrants, loadTaint } = await import("../src/background/policy-state");
    await Promise.all([addTaint("https://a.test"), addGrant("https://b.test", "interact", 10)]);
    expect(await loadTaint()).toEqual(["https://a.test"]);
    expect((await loadGrants()).length).toBe(1);
  });
});
