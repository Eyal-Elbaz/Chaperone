import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { buildSnapshot, resolveRef } from "../src/content/dom";

let window: Window;

beforeEach(() => {
  window = new Window({ url: "https://shop.example/checkout" });
  const globals = globalThis as Record<string, unknown>;
  const source = window as unknown as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(source)) {
    if (key in globals) continue;
    try {
      globals[key] = source[key];
    } catch {
      // Some window properties are read-only accessors; DOM code only needs
      // the constructors and document/window.
    }
  }
  globals.window = window;
  globals.document = window.document;
  globals.getComputedStyle = window.getComputedStyle.bind(window);
});

afterEach(() => {
  window.close();
});

function options(overrides: Partial<Parameters<typeof buildSnapshot>[0]> = {}) {
  return {
    maskField: () => undefined,
    maskText: (text: string) => text,
    getAccessibleName: (element: Element) => element.getAttribute("aria-label") ?? (element.textContent ?? "").trim(),
    maxChars: 30_000,
    ...overrides,
  };
}

describe("buildSnapshot", () => {
  test("assigns stable refs to interactive elements", () => {
    document.body.innerHTML = `
      <main>
        <h1>Checkout</h1>
        <p>Order summary</p>
        <button aria-label="Delete account">Delete account</button>
        <a href="https://other.test/">Other site</a>
        <input aria-label="Card number" type="text" />
      </main>`;
    const snapshot = buildSnapshot(options());
    const refs = Object.keys(snapshot.refTable.entries);
    expect(refs.length).toBe(3);
    expect(snapshot.text).toContain("button \"Delete account\"");
    for (const ref of refs) expect(resolveRef(ref)).toBeDefined();
  });

  test("refs are never recycled across snapshots", () => {
    document.body.innerHTML = `<button>One</button>`;
    const first = buildSnapshot(options());
    document.body.innerHTML = `<button>Two</button>`;
    const second = buildSnapshot(options());
    const firstRef = Object.keys(first.refTable.entries)[0]!;
    const secondRef = Object.keys(second.refTable.entries)[0]!;
    expect(secondRef).not.toBe(firstRef);
  });

  test("password values are masked even without a maskField callback", () => {
    document.body.innerHTML = `<input type="password" aria-label="Password" value="hunter2" />`;
    const snapshot = buildSnapshot(options());
    expect(snapshot.text).not.toContain("hunter2");
    expect(snapshot.text).toContain("[masked:password]");
  });

  test("maskField is applied to sensitive inputs", () => {
    document.body.innerHTML = `<input type="text" aria-label="Card" value="4111111111111111" />`;
    const snapshot = buildSnapshot(options({ maskField: () => "card" }));
    expect(snapshot.text).not.toContain("4111111111111111");
    expect(snapshot.text).toContain("[masked:card]");
  });

  test("hidden elements are not given refs", () => {
    document.body.innerHTML = `<button style="display:none">Hidden button</button><button>Visible</button>`;
    const snapshot = buildSnapshot(options());
    const entries = Object.values(snapshot.refTable.entries);
    expect(entries.length).toBe(1);
    expect(entries[0]!.label).toBe("Visible");
  });

  test("truncates at maxChars", () => {
    document.body.innerHTML = Array.from({ length: 200 }, (_, index) => `<p>paragraph ${index} with some text</p>`).join("");
    const snapshot = buildSnapshot(options({ maxChars: 300 }));
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.text.length).toBeLessThan(400);
    expect(snapshot.text).toContain("snapshot truncated");
  });
});
