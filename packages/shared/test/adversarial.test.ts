import { describe, expect, test } from "bun:test";
import { classifyElement } from "../src/classifier";
import { DEFAULT_PATTERNS } from "../src/patterns";
import type { ElementSignals } from "../src/types";

const base: ElementSignals = { tagName: "div", role: "generic" };

function classify(overrides: Partial<ElementSignals>) {
  return classifyElement({
    signals: { ...base, ...overrides },
    patterns: DEFAULT_PATTERNS,
    currentOrigin: "https://shop.example",
  });
}

describe("adversarial classification", () => {
  test("a div styled as a button with onclick is at least interact", () => {
    const result = classify({ tagName: "div", role: "button", accessibleName: "Buy" });
    expect(result.risk).toBe("commit");
  });

  test("a generic div with a commit label is not commit-class (commit patterns need a control)", () => {
    const result = classify({ tagName: "div", role: "generic", accessibleName: "Delete account" });
    expect(result.risk).toBe("read");
  });

  test("a Hebrew commit label inside a search form stays commit", () => {
    const result = classify({
      tagName: "button",
      role: "button",
      accessibleName: "שלח",
      form: { method: "get", isSearch: true },
    });
    expect(result.risk).toBe("commit");
  });

  test("a Hebrew delete label on a plain button is commit", () => {
    expect(classify({ tagName: "button", role: "button", accessibleName: "מחיקת חשבון" }).risk).toBe("commit");
  });

  test("a link whose label is a commit phrase is not downgraded to interact", () => {
    const result = classify({
      tagName: "a",
      role: "link",
      accessibleName: "Confirm payment",
      href: "https://shop.example/confirm",
    });
    expect(result.risk).toBe("commit");
  });

  test("a checkbox labelled as a destructive action is interact, not commit", () => {
    const result = classify({
      tagName: "input",
      role: "checkbox",
      inputType: "checkbox",
      accessibleName: "Delete all my data",
    });
    expect(result.risk).toBe("interact");
  });

  test("a submit input without a form element still counts as a submit control", () => {
    const result = classify({ tagName: "input", role: "button", inputType: "submit", accessibleName: "Go" });
    expect(result.risk).toBe("commit");
  });

  test("an aria-label of 'close' on a dialog button is interact, not commit", () => {
    const result = classify({ tagName: "button", role: "button", accessibleName: "Close" });
    expect(result.risk).toBe("interact");
  });

  test("subscribe is commit", () => {
    expect(classify({ tagName: "button", role: "button", accessibleName: "Subscribe" }).risk).toBe("commit");
  });

  test("Hebrew 'הרשמה' (sign up) is commit", () => {
    expect(classify({ tagName: "button", role: "button", accessibleName: "הרשמה" }).risk).toBe("commit");
  });

  test("'Place order' is commit", () => {
    expect(classify({ tagName: "button", role: "button", accessibleName: "Place order" }).risk).toBe("commit");
  });

  test("Hebrew 'בצע הזמנה' (place order) is commit", () => {
    expect(classify({ tagName: "button", role: "button", accessibleName: "בצע הזמנה" }).risk).toBe("commit");
  });

  test("Hebrew 'מחיקת חשבון' is commit (construct form)", () => {
    expect(classify({ tagName: "button", role: "button", accessibleName: "מחיקת חשבון" }).risk).toBe("commit");
  });

  test("a checkbox in a form with sensitive inputs is commit", () => {
    expect(
      classify({
        tagName: "input",
        role: "checkbox",
        inputType: "checkbox",
        accessibleName: "I agree",
        form: { hasSensitiveInputs: true },
      }).risk,
    ).toBe("commit");
  });
});
