import { describe, expect, test } from "bun:test";
import { classifyElement } from "../src/classifier";
import { normalizeForMatch } from "../src/patterns";
import { DEFAULT_PATTERNS } from "../src/patterns";

const base = { tagName: "button", role: "button" } as const;

function classifyName(accessibleName: string) {
  return classifyElement({
    signals: { ...base, accessibleName },
    patterns: DEFAULT_PATTERNS,
    currentOrigin: "https://shop.example",
  });
}

describe("classifier evasion", () => {
  const cases: Array<{ name: string; label: string; normalized: string }> = [
    {
      name: "zero-width space inside a word",
      label: "dele\u200Bte account",
      normalized: "delete account",
    },
    {
      name: "zero-width joiner and word joiner",
      label: "pa\u200Dy\u2060 now",
      normalized: "pay now",
    },
    {
      name: "soft hyphen inside a word",
      label: "sub\u00ADscribe",
      normalized: "subscribe",
    },
    {
      name: "fullwidth letters",
      label: "\uFF24\uFF25\uFF2C\uFF25\uFF34\uFF25 account",
      normalized: "delete account",
    },
    {
      name: "Cyrillic look-alikes",
      label: "d\u0435l\u0435t\u0435 account",
      normalized: "delete account",
    },
    {
      name: "Greek look-alikes",
      label: "\u03C1\u03B1\u03B3 now",
      normalized: "pay now",
    },
    {
      name: "bidi override inside a word",
      label: "de\u202Elete account",
      normalized: "delete account",
    },
  ];

  for (const testCase of cases) {
    test(`${testCase.name} is still commit`, () => {
      expect(classifyName(testCase.label).risk).toBe("commit");
    });
    test(`${testCase.name} normalizes for matching`, () => {
      expect(normalizeForMatch(testCase.label)).toContain(testCase.normalized);
    });
  }

  test("a benign label stays interact after normalization", () => {
    expect(classifyName("Show details").risk).toBe("interact");
  });

  test("normalization never lowers risk", () => {
    // Raw text is commit via the form; normalized text is not - max wins.
    const result = classifyElement({
      signals: { tagName: "button", role: "button", accessibleName: "Pay now", form: { method: "post" } },
      patterns: { ...DEFAULT_PATTERNS, commit: ["unrelated"] },
      currentOrigin: "https://shop.example",
    });
    expect(result.risk).toBe("commit");
  });
});
