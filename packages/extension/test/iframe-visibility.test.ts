import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { buildSnapshot } from "../src/content/dom";

let window: Window;

beforeEach(() => {
  window = new Window({ url: "https://shop.example/" });
  const globals = globalThis as Record<string, unknown>;
  const source = window as unknown as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(source)) {
    try {
      globals[key] = source[key];
    } catch {
      // read-only accessors are not needed
    }
  }
  globals.window = window;
  globals.document = window.document;
  globals.getComputedStyle = window.getComputedStyle.bind(window);
});

afterEach(() => {
  window.close();
});

function snapshot() {
  return buildSnapshot({
    maskField: () => undefined,
    maskText: (text) => text,
    getAccessibleName: (element: Element) => element.getAttribute("aria-label") ?? (element.textContent ?? "").trim(),
    maxChars: 30_000,
  });
}

describe("iframe visibility", () => {
  test("snapshot marks an iframe as contents not visible", () => {
    document.body.innerHTML = `<iframe title="Payment widget" srcdoc="<button>Pay now</button>"></iframe>`;
    const result = snapshot();
    expect(result.text).toContain('iframe "Payment widget"');
    expect(result.text.toLowerCase()).toContain("not visible");
    // Nothing inside the frame is exposed as a ref.
    expect(Object.keys(result.refTable.entries).length).toBe(0);
  });

  test("aria-label is used when there is no title", () => {
    document.body.innerHTML = `<iframe aria-label="Support chat"></iframe>`;
    expect(snapshot().text).toContain('iframe "Support chat"');
  });

  test("an untitled iframe still gets an explicit notice", () => {
    document.body.innerHTML = `<iframe></iframe>`;
    const text = snapshot().text;
    expect(text).toContain("iframe");
    expect(text.toLowerCase()).toContain("not visible");
  });
});
