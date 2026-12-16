import { describe, expect, test } from "bun:test";
import { classifyKey, classifyNavigation } from "../src/classifier";
import type { RiskClass } from "../src/types";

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
