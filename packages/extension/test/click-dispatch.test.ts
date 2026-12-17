import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { clickElement, coveringElement, type HitTester } from "../src/content/dom";

let window: Window;
let originalGetBoundingClientRect: Element["getBoundingClientRect"];

beforeEach(() => {
  window = new Window({ url: "https://shop.example/" });
  const globals = globalThis as Record<string, unknown>;
  const source = window as unknown as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(source)) {
    if (key in globals) continue;
    try {
      globals[key] = source[key];
    } catch {
      // read-only accessors are not needed
    }
  }
  globals.window = window;
  globals.document = window.document;
  globals.getComputedStyle = window.getComputedStyle.bind(window);
  const withLayout = (rect: Partial<DOMRect>) => () =>
    ({
      left: 10,
      top: 10,
      width: 100,
      height: 40,
      right: 110,
      bottom: 50,
      x: 10,
      y: 10,
      toJSON: () => ({}),
      ...rect,
    }) as DOMRect;
  // happy-dom shares Element across windows, so the stub must be restored to
  // avoid leaking fake layout into other test files.
  originalGetBoundingClientRect = window.Element.prototype.getBoundingClientRect;
  (window.Element.prototype as unknown as Record<string, unknown>).getBoundingClientRect = withLayout({});
});

afterEach(() => {
  (window.Element.prototype as unknown as Record<string, unknown>).getBoundingClientRect = originalGetBoundingClientRect;
  window.close();
});

describe("click dispatch", () => {
  test("a plain click dispatches a click event on the target", () => {
    document.body.innerHTML = `<button id="target">Go</button>`;
    const target = document.getElementById("target")!;
    let fired = 0;
    target.addEventListener("click", () => fired++);
    clickElement(target as HTMLButtonElement, () => target);
    expect(fired).toBe(1);
  });

  test("an overlay covering the target aborts the click", () => {
    document.body.innerHTML = `<button id="target">Delete account</button><div id="overlay"></div>`;
    const target = document.getElementById("target")!;
    const overlay = document.getElementById("overlay")!;
    let fired = 0;
    target.addEventListener("click", () => fired++);
    // The user would actually hit the overlay.
    const hitTest: HitTester = () => overlay;
    expect(() => clickElement(target as HTMLButtonElement, hitTest)).toThrow(/covered by <div>/);
    expect(fired).toBe(0);
  });

  test("an invisible overlay still aborts (the user cannot see the target)", () => {
    document.body.innerHTML = `<button id="target">Pay now</button><div id="ghost" style="opacity:0"></div>`;
    const target = document.getElementById("target")!;
    const ghost = document.getElementById("ghost")!;
    // elementFromPoint sees transparent overlays, so the hit tester returns it.
    expect(() => clickElement(target as HTMLButtonElement, () => ghost)).toThrow();
  });

  test("a pointer-events:none overlay does not abort (hit test returns the target)", () => {
    document.body.innerHTML = `<button id="target">Go</button><div id="decoration" style="pointer-events:none"></div>`;
    const target = document.getElementById("target")!;
    let fired = 0;
    target.addEventListener("click", () => fired++);
    // A pointer-events:none overlay is not hit-testable, so the tester skips it.
    clickElement(target as HTMLButtonElement, () => target);
    expect(fired).toBe(1);
  });

  test("a target inside a wrapper clicks normally (ancestor hit is not covering)", () => {
    document.body.innerHTML = `<div id="wrapper"><button id="target">Go</button></div>`;
    const target = document.getElementById("target")!;
    const wrapper = document.getElementById("wrapper")!;
    let fired = 0;
    target.addEventListener("click", () => fired++);
    clickElement(target as HTMLButtonElement, () => wrapper);
    expect(fired).toBe(1);
  });

  test("a child of the target at the hit point is not covering", () => {
    document.body.innerHTML = `<button id="target"><span id="inner">Go</span></button>`;
    const target = document.getElementById("target")!;
    const inner = document.getElementById("inner")!;
    let fired = 0;
    target.addEventListener("click", () => fired++);
    clickElement(target as HTMLButtonElement, () => inner);
    expect(fired).toBe(1);
  });

  test("no hit-testing available means the click proceeds", () => {
    document.body.innerHTML = `<button id="target">Go</button>`;
    const target = document.getElementById("target")!;
    let fired = 0;
    target.addEventListener("click", () => fired++);
    clickElement(target as HTMLButtonElement, () => null);
    expect(fired).toBe(1);
  });

  test("coveringElement reports the overlay and ignores self", () => {
    document.body.innerHTML = `<button id="target">Go</button><div id="overlay"></div>`;
    const target = document.getElementById("target")!;
    const overlay = document.getElementById("overlay")!;
    expect(coveringElement(target as HTMLButtonElement, () => target)).toBeUndefined();
    expect(coveringElement(target as HTMLButtonElement, () => overlay)).toBe(overlay);
  });
});
