import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { acquireChrome } from "./support/chrome-lock";

interface FakeArea {
  data: Map<string, unknown>;
  get(keys: string): Promise<Record<string, unknown>>;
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

describe("session epoch", () => {
  test("first run after a browser restart is reported as restarted", async () => {
    const { checkSessionEpoch } = await import("../src/background/policy-state");
    expect(await checkSessionEpoch()).toBe("restarted");
  });

  test("a live session (worker restart) is reported as fresh", async () => {
    const { checkSessionEpoch } = await import("../src/background/policy-state");
    await checkSessionEpoch();
    // Worker restart: session storage still holds the epoch.
    expect(await checkSessionEpoch()).toBe("fresh");
  });

  test("grants and taint live in session storage, attachments in local", async () => {
    const { addGrant, addTaint, loadGrants, loadTaint } = await import("../src/background/policy-state");
    const { loadAttachedTabs, saveAttachedTabs } = await import("../src/background/tabs");
    await addGrant("https://a.test", "write", 5);
    await addTaint("https://a.test");
    await saveAttachedTabs([
      { tabId: 1, windowId: 1, url: "https://a.test/", title: "A", origin: "https://a.test", attachedAt: Date.now() },
    ]);
    expect((await loadGrants()).length).toBe(1);
    expect(await loadTaint()).toEqual(["https://a.test"]);
    expect(session.data.has("chaperone:grants")).toBe(true);
    expect(local.data.has("chaperone:attached-tabs")).toBe(true);
  });

  test("a commit grant is never stored", async () => {
    const { addGrant, loadGrants } = await import("../src/background/policy-state");
    await addGrant("https://a.test", "commit", 30);
    expect(await loadGrants()).toEqual([]);
  });
});
