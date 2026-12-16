import { describe, expect, test } from "bun:test";
import { decideOriginChange } from "../src/background/origin-change";
import type { AttachedTab } from "../src/background/tabs";

function tab(tabId: number, origin: string): AttachedTab {
  return { tabId, windowId: 1, url: `${origin}/`, title: "t", origin, attachedAt: 0 };
}

const A = "https://a.test";
const B = "https://b.test";

describe("decideOriginChange", () => {
  const cases: Array<{
    name: string;
    entry: AttachedTab;
    attached: AttachedTab[];
    url: string;
    expectKind: string;
    expectOrigin?: string;
  }> = [
    // Redirect, meta refresh, location change and history all produce a URL change.
    { name: "redirect to another origin detaches", entry: tab(1, A), attached: [tab(1, A)], url: `${B}/landing`, expectKind: "detach" },
    { name: "meta refresh to another origin detaches", entry: tab(1, A), attached: [tab(1, A)], url: `${B}/refreshed`, expectKind: "detach" },
    { name: "location change to another origin detaches", entry: tab(1, A), attached: [tab(1, A)], url: `${B}/x`, expectKind: "detach" },
    { name: "history navigation to another origin detaches", entry: tab(1, A), attached: [tab(1, A)], url: `${B}/y`, expectKind: "detach" },
    { name: "same-origin change keeps the tab", entry: tab(1, A), attached: [tab(1, A)], url: `${A}/next`, expectKind: "keep" },
    {
      name: "moving to an origin the user already attached re-points the entry",
      entry: tab(1, A),
      attached: [tab(1, A), tab(2, B)],
      url: `${B}/page`,
      expectKind: "repoint",
      expectOrigin: B,
    },
    { name: "non-http(s) navigation detaches", entry: tab(1, A), attached: [tab(1, A)], url: "chrome://settings", expectKind: "detach" },
    { name: "about:blank detaches", entry: tab(1, A), attached: [tab(1, A)], url: "about:blank", expectKind: "detach" },
    {
      name: "same origin but different port detaches",
      entry: tab(1, "http://127.0.0.1:4173"),
      attached: [tab(1, "http://127.0.0.1:4173")],
      url: "http://127.0.0.1:5000/",
      expectKind: "detach",
    },
  ];
  for (const testCase of cases) {
    test(testCase.name, () => {
      const action = decideOriginChange(testCase.entry, testCase.url, testCase.attached);
      expect(action.kind).toBe(testCase.expectKind as never);
      if (testCase.expectOrigin && action.kind === "repoint") expect(action.origin).toBe(testCase.expectOrigin);
    });
  }
});
