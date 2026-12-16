import { describe, expect, test } from "bun:test";
import { classifyElement, classifyKey } from "../src/classifier";
import { DEFAULT_PATTERNS } from "../src/patterns";
import type { ElementSignals, RiskClass } from "../src/types";

const base: ElementSignals = { tagName: "div", role: "generic" };

interface Case {
  name: string;
  signals: Partial<ElementSignals>;
  expect: RiskClass;
}

const cases: Case[] = [
  { name: "plain heading is read", signals: { tagName: "h2", role: "heading", accessibleName: "Welcome" }, expect: "read" },
  { name: "paragraph is read", signals: { tagName: "p", role: "paragraph", accessibleName: "Some text" }, expect: "read" },
  { name: "button is interact", signals: { tagName: "button", role: "button", accessibleName: "Show details" }, expect: "interact" },
  { name: "link is interact", signals: { tagName: "a", role: "link", accessibleName: "Docs", href: "https://example.com/docs" }, expect: "interact" },
  { name: "cross-origin link is navigation", signals: { tagName: "a", role: "link", accessibleName: "Other site", href: "https://other.test/page" }, expect: "navigation" },
  { name: "same-origin link stays interact", signals: { tagName: "a", role: "link", accessibleName: "More", href: "/more" }, expect: "interact" },
  { name: "text input is write", signals: { tagName: "input", role: "textbox", inputType: "text", accessibleName: "Name" }, expect: "write" },
  { name: "textarea is write", signals: { tagName: "textarea", role: "textbox", accessibleName: "Comment" }, expect: "write" },
  { name: "contenteditable is write", signals: { tagName: "div", role: "textbox", isContentEditable: true, accessibleName: "Note" }, expect: "write" },
  { name: "checkbox is interact", signals: { tagName: "input", role: "checkbox", inputType: "checkbox", accessibleName: "Remember me" }, expect: "interact" },
  { name: "delete account button is commit", signals: { tagName: "button", role: "button", accessibleName: "Delete account" }, expect: "commit" },
  { name: "Hebrew delete button is commit", signals: { tagName: "button", role: "button", accessibleName: "מחק חשבון" }, expect: "commit" },
  { name: "pay button is commit", signals: { tagName: "button", role: "button", accessibleName: "Pay now" }, expect: "commit" },
  { name: "submit inside form is commit", signals: { tagName: "button", role: "button", accessibleName: "Continue", form: { method: "post" } }, expect: "commit" },
  { name: "submit with sensitive inputs is commit", signals: { tagName: "button", role: "button", accessibleName: "Go", form: { hasSensitiveInputs: true } }, expect: "commit" },
  { name: "search submit is write", signals: { tagName: "button", role: "button", accessibleName: "Go", form: { isSearch: true } }, expect: "write" },
  { name: "send button is commit", signals: { tagName: "button", role: "button", accessibleName: "Send message" }, expect: "commit" },
  { name: "expand button is interact", signals: { tagName: "button", role: "button", accessibleName: "Expand" }, expect: "interact" },
];

describe("classifyElement", () => {
  for (const testCase of cases) {
    test(testCase.name, () => {
      const result = classifyElement({
        signals: { ...base, ...testCase.signals },
        patterns: DEFAULT_PATTERNS,
        currentOrigin: "https://example.com",
      });
      expect(result.risk).toBe(testCase.expect);
    });
  }

  test("commit pattern beats form submit classification", () => {
    const result = classifyElement({
      signals: { tagName: "button", role: "button", accessibleName: "Delete account" },
      patterns: DEFAULT_PATTERNS,
    });
    expect(result.risk).toBe("commit");
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  test("custom patterns override defaults", () => {
    const result = classifyElement({
      signals: { tagName: "button", role: "button", accessibleName: "Archive" },
      patterns: { ...DEFAULT_PATTERNS, commit: ["archive"] },
    });
    expect(result.risk).toBe("commit");
  });
});

describe("classifyKey", () => {
  test("enter inside a form is commit", () => {
    expect(classifyKey("Enter", { tagName: "input", role: "textbox", form: { method: "post" } }).risk).toBe("commit");
  });
  test("enter outside a form is interact", () => {
    expect(classifyKey("Enter").risk).toBe("interact");
  });
  test("arrow keys are interact", () => {
    expect(classifyKey("ArrowDown").risk).toBe("interact");
  });
  test("typing keys are write", () => {
    expect(classifyKey("a").risk).toBe("write");
  });
});
