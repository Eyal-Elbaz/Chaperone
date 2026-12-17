import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { DEFAULT_PATTERNS } from "@chaperone/shared";
import { handleRequest } from "../src/content/content";

let window: Window;

beforeEach(() => {
  window = new Window({ url: "https://shop.example/" });
  const globals = globalThis as Record<string, unknown>;
  const source = window as unknown as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(source)) {
    try {
      globals[key] = source[key];
    } catch {
      // read-only accessors are not used by the helpers
    }
  }
  globals.window = window;
  globals.document = window.document;
  globals.getComputedStyle = window.getComputedStyle.bind(window);
});

afterEach(() => {
  window.close();
});

function describeButton(): { reasons: string[] | undefined; risk: string } {
  const snap = handleRequest({
    op: "snapshot",
    masking: { maskEmail: false, maskPhone: false },
    maxChars: 30_000,
    patterns: DEFAULT_PATTERNS,
  });
  if (!snap.ok || snap.op !== "snapshot") throw new Error("snapshot failed");
  const ref = Object.keys(snap.entries)[0]!;
  const described = handleRequest({ op: "describe", ref, patterns: DEFAULT_PATTERNS });
  if (!described.ok || described.op !== "describe") throw new Error("describe failed");
  return { reasons: described.entry.reasons, risk: described.entry.risk };
}

describe("classification reasons", () => {
  test("describe exposes the reasons a commit button was classified commit", () => {
    document.body.innerHTML = `<button aria-label="Delete account">Delete account</button>`;
    const { risk, reasons } = describeButton();
    expect(risk).toBe("commit");
    expect(reasons).toBeDefined();
    expect(reasons?.some((reason) => reason.includes("commit pattern"))).toBe(true);
  });

  test("describe exposes reasons for an interact button", () => {
    document.body.innerHTML = `<button type="button" aria-label="Show details">Show details</button>`;
    const { risk, reasons } = describeButton();
    expect(risk).toBe("interact");
    expect(reasons?.some((reason) => reason.includes("interactive control"))).toBe(true);
  });
});
