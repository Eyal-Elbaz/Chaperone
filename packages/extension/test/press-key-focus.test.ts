import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { DEFAULT_PATTERNS } from "@chaperone/shared";
import { handleRequest } from "../src/content/content";
import type { RefFingerprint } from "../src/content/dom";

let window: Window;

beforeEach(() => {
  window = new Window({ url: "https://shop.example/" });
  const globals = globalThis as Record<string, unknown>;
  const source = window as unknown as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(source)) {
    if (key in globals) continue;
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

const patterns = DEFAULT_PATTERNS;

function describeFocused(): { fingerprint: RefFingerprint } {
  const response = handleRequest({ op: "describe_focused", patterns }) as
    | { ok: true; op: "focused"; fingerprint?: RefFingerprint }
    | { ok: false; error: string };
  if (!response.ok) throw new Error(response.error);
  if (!response.fingerprint) throw new Error("describe_focused returned no fingerprint");
  return { fingerprint: response.fingerprint };
}

describe("press_key focus fingerprint", () => {
  test("aborts when focus moves between approval and press", () => {
    document.body.innerHTML = `
      <form action="/delete" method="post">
        <input id="first" aria-label="First field" />
        <button id="second" type="submit" aria-label="Delete account">Delete account</button>
      </form>`;
    const first = document.getElementById("first") as HTMLElement;
    const second = document.getElementById("second") as HTMLElement;
    first.focus();
    const { fingerprint } = describeFocused();

    // Focus moves to the submit button while approval is pending.
    second.focus();
    const press = handleRequest({ op: "press_key", key: "Enter", expected: fingerprint });
    expect(press.ok).toBe(false);
    if (!press.ok) expect(press.error).toMatch(/focus|target changed/i);
  });

  test("succeeds when focus stays on the fingerprinted element", () => {
    document.body.innerHTML = `
      <form action="/delete" method="post">
        <input id="first" aria-label="First field" />
        <button id="second" type="submit" aria-label="Delete account">Delete account</button>
      </form>`;
    const first = document.getElementById("first") as HTMLElement;
    first.focus();
    const { fingerprint } = describeFocused();
    const press = handleRequest({ op: "press_key", key: "Enter", expected: fingerprint });
    expect(press.ok).toBe(true);
  });

  test("aborts when focus is lost to the body", () => {
    document.body.innerHTML = `<input id="first" aria-label="First field" /><input id="other" aria-label="Other" />`;
    const first = document.getElementById("first") as HTMLElement;
    first.focus();
    const { fingerprint } = describeFocused();
    (document.activeElement as HTMLElement | null)?.blur();
    const press = handleRequest({ op: "press_key", key: "Enter", expected: fingerprint });
    expect(press.ok).toBe(false);
  });

  test("aborts when the focused element is replaced by a lookalike", () => {
    document.body.innerHTML = `<button id="target" aria-label="Cancel">Cancel</button>`;
    const target = document.getElementById("target") as HTMLElement;
    target.focus();
    const { fingerprint } = describeFocused();
    const replacement = document.createElement("button");
    replacement.setAttribute("aria-label", "Cancel");
    replacement.textContent = "Cancel";
    target.replaceWith(replacement);
    replacement.focus();
    const press = handleRequest({ op: "press_key", key: "Enter", expected: fingerprint });
    expect(press.ok).toBe(false);
  });
});
