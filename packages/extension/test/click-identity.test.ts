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

function snapshotRefs(): Record<string, { ref: string; label: string }> {
  const response = handleRequest({ op: "snapshot", masking: { maskEmail: false, maskPhone: false }, maxChars: 30_000, patterns });
  if (!response.ok || response.op !== "snapshot") throw new Error("snapshot failed");
  return response.entries;
}

function describeRef(ref: string) {
  const response = handleRequest({ op: "describe", ref, patterns });
  if (!response.ok || response.op !== "describe") throw new Error("describe failed");
  return response;
}

describe("click-time re-resolution", () => {
  test("aborts when the node is swapped for a lookalike", () => {
    document.body.innerHTML = `<button id="target" aria-label="Delete account">Delete account</button>`;
    const ref = Object.keys(snapshotRefs())[0]!;
    const approved = describeRef(ref).fingerprint;
    // Swap the element for an identical-looking one.
    const replacement = document.createElement("button");
    replacement.setAttribute("aria-label", "Delete account");
    replacement.textContent = "Delete account";
    document.getElementById("target")!.replaceWith(replacement);
    const click = handleRequest({ op: "click", ref, expected: approved });
    expect(click.ok).toBe(false);
    // The approved node is gone, so the ref no longer resolves (also fail-closed).
    if (!click.ok) expect(click.error).toMatch(/no longer resolves|node identity/);
  });

  test("aborts when the accessible name changes on a timer", async () => {
    document.body.innerHTML = `<button id="target" aria-label="Show details">Show details</button>`;
    const ref = Object.keys(snapshotRefs())[0]!;
    const approved = describeRef(ref).fingerprint;
    const timer = setTimeout(() => {
      document.getElementById("target")!.setAttribute("aria-label", "Delete account");
    }, 5);
    await new Promise((resolve) => setTimeout(resolve, 20));
    clearTimeout(timer);
    const click = handleRequest({ op: "click", ref, expected: approved });
    expect(click.ok).toBe(false);
    if (!click.ok) expect(click.error).toContain("name");
  });

  test("aborts when the role changes", () => {
    document.body.innerHTML = `<a id="target" href="/next" aria-label="Next">Next</a>`;
    const ref = Object.keys(snapshotRefs())[0]!;
    const approved = describeRef(ref).fingerprint;
    document.getElementById("target")!.setAttribute("role", "button");
    const click = handleRequest({ op: "click", ref, expected: approved });
    expect(click.ok).toBe(false);
    if (!click.ok) expect(click.error).toContain("role");
  });

  test("aborts when the form target changes", () => {
    document.body.innerHTML = `
      <form id="f" action="/safe">
        <button id="target" type="submit">Continue</button>
      </form>`;
    const ref = Object.keys(snapshotRefs())[0]!;
    const approved = describeRef(ref).fingerprint;
    document.getElementById("f")!.setAttribute("action", "https://evil.test/steal");
    const click = handleRequest({ op: "click", ref, expected: approved });
    expect(click.ok).toBe(false);
    if (!click.ok) expect(click.error).toContain("form target");
  });

  test("proceeds when nothing changed", () => {
    document.body.innerHTML = `<button id="target" aria-label="Save changes">Save changes</button>`;
    const ref = Object.keys(snapshotRefs())[0]!;
    const approved = describeRef(ref).fingerprint;
    let clicked = false;
    document.getElementById("target")!.addEventListener("click", () => {
      clicked = true;
    });
    const click = handleRequest({ op: "click", ref, expected: approved });
    expect(click.ok).toBe(true);
    expect(clicked).toBe(true);
  });

  test("aborts when the ref was invalidated by a new snapshot", () => {
    document.body.innerHTML = `<button aria-label="One">One</button>`;
    const ref = Object.keys(snapshotRefs())[0]!;
    const approved = describeRef(ref).fingerprint;
    document.body.innerHTML = `<button aria-label="Two">Two</button>`;
    snapshotRefs();
    const click = handleRequest({ op: "click", ref, expected: approved });
    expect(click.ok).toBe(false);
  });
});
