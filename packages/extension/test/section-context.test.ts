import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { elementSignals } from "../src/content/dom";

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

describe("sectionLabel extraction", () => {
  test("uses a section's aria-label", () => {
    document.body.innerHTML = `
      <section aria-label="Danger zone">
        <button id="b" type="button">Continue</button>
      </section>`;
    const button = document.getElementById("b")!;
    expect(elementSignals(button, "Continue").sectionLabel).toBe("Danger zone");
  });

  test("uses a fieldset legend", () => {
    document.body.innerHTML = `
      <form>
        <fieldset>
          <legend>Payment details</legend>
          <button id="b" type="submit">Continue</button>
        </fieldset>
      </form>`;
    const button = document.getElementById("b")!;
    expect(elementSignals(button, "Continue").sectionLabel).toBe("Payment details");
  });

  test("falls back to the nearest heading in an ancestor", () => {
    document.body.innerHTML = `
      <section>
        <h2>Danger zone</h2>
        <p>Irreversible actions</p>
        <div><button id="b" type="button">Continue</button></div>
      </section>`;
    const button = document.getElementById("b")!;
    expect(elementSignals(button, "Continue").sectionLabel).toBe("Danger zone");
  });

  test("no surrounding context yields undefined", () => {
    document.body.innerHTML = `<button id="b" type="button">Continue</button>`;
    const button = document.getElementById("b")!;
    expect(elementSignals(button, "Continue").sectionLabel).toBeUndefined();
  });
});
