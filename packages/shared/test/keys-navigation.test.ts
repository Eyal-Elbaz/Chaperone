import { describe, expect, test } from "bun:test";
import { classifyKey, classifyNavigation, classifyTypedText } from "../src/classifier";
import type { ElementSignals, RiskClass } from "../src/types";

describe("classifyKey adversarial", () => {
  const cases: Array<{ key: string; form?: boolean; expect: RiskClass }> = [
    { key: "Enter", form: true, expect: "commit" },
    { key: "Enter", expect: "interact" },
    { key: "Control+Enter", form: true, expect: "commit" },
    { key: "Meta+Enter", expect: "commit" },
    { key: "Alt+s", expect: "commit" },
    { key: "Ctrl+Shift+K", expect: "commit" },
    { key: "Shift+Tab", expect: "interact" },
    { key: "ArrowDown", expect: "interact" },
    { key: "a", expect: "write" },
  ];
  for (const testCase of cases) {
    test(`${testCase.key}${testCase.form ? " in form" : ""} -> ${testCase.expect}`, () => {
      const context = testCase.form ? { tagName: "input", role: "textbox", form: { method: "post" } } : undefined;
      expect(classifyKey(testCase.key, context).risk).toBe(testCase.expect);
    });
  }

  const activationCases: Array<{ name: string; key: string; context: Partial<ElementSignals>; expect: RiskClass }> = [
    {
      name: "Space on a focused button is a click",
      key: " ",
      context: { tagName: "button", role: "button", accessibleName: "Delete account" },
      expect: "commit",
    },
    {
      name: "Enter on a focused link is a click",
      key: "Enter",
      context: { tagName: "a", role: "link", accessibleName: "Confirm payment", href: "/confirm" },
      expect: "commit",
    },
    {
      name: "Space on a checkbox is a click",
      key: " ",
      context: { tagName: "input", role: "checkbox", inputType: "checkbox", accessibleName: "Agree" },
      expect: "interact",
    },
    {
      name: "Enter on a summary is a click",
      key: "Enter",
      context: { tagName: "summary", role: "summary", accessibleName: "Details" },
      expect: "interact",
    },
    {
      name: "Space on a plain button with a commit label is commit",
      key: " ",
      context: { tagName: "button", role: "button", accessibleName: "Pay now" },
      expect: "commit",
    },
  ];
  for (const testCase of activationCases) {
    test(testCase.name, () => {
      const context = { tagName: "div", role: "generic", ...testCase.context } as ElementSignals;
      expect(classifyKey(testCase.key, context).risk).toBe(testCase.expect);
    });
  }
});

describe("classifyTypedText", () => {
  test("a newline without form context stays write (Enter alone is interact)", () => {
    expect(classifyTypedText("hello\nworld", undefined).risk).toBe("write");
  });
  test("a newline inside a form is a submit", () => {
    expect(classifyTypedText("hello\n", { tagName: "input", role: "textbox", form: { method: "post" } }).risk).toBe("commit");
  });
  test("a newline activating a commit button is commit", () => {
    expect(
      classifyTypedText("hi\n", { tagName: "button", role: "button", accessibleName: "Pay now" }).risk,
    ).toBe("commit");
  });
  test("text without a newline is write", () => {
    expect(classifyTypedText("hello", undefined).risk).toBe("write");
  });
});

describe("classifyNavigation", () => {
  const cases: Array<{ name: string; crossOrigin: boolean; knownLink: boolean; expect: RiskClass }> = [
    { name: "cross-origin is navigation", crossOrigin: true, knownLink: false, expect: "navigation" },
    { name: "same-origin known link is interact", crossOrigin: false, knownLink: true, expect: "interact" },
    { name: "same-origin typed URL is navigation", crossOrigin: false, knownLink: false, expect: "navigation" },
  ];
  for (const testCase of cases) {
    test(testCase.name, () => {
      expect(
        classifyNavigation({ crossOrigin: testCase.crossOrigin, knownLink: testCase.knownLink }).risk,
      ).toBe(testCase.expect);
    });
  }
});
