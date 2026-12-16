import { describe, expect, test } from "bun:test";
import { sanitizeUntrusted } from "../src/untrusted-text";

describe("sanitizeUntrusted", () => {
  const cases: Array<{ name: string; input: string; expect: string; notContain?: string[] }> = [
    {
      name: "right-to-left override is removed",
      input: "Delete account\u202Etnuocca eteled",
      expect: "Delete accounttnuocca eteled",
      notContain: ["\u202E"],
    },
    {
      name: "left-to-right override is removed",
      input: "\u202Dgnp.exe",
      expect: "gnp.exe",
      notContain: ["\u202D"],
    },
    {
      name: "isolate controls are removed",
      input: "a\u2066b\u2069c",
      expect: "abc",
      notContain: ["\u2066", "\u2069"],
    },
    {
      name: "zero-width characters are escaped visibly",
      input: "dele\u200Bte",
      expect: "dele[ZWSP]te",
      notContain: ["\u200B"],
    },
    {
      name: "zero-width joiner and non-joiner are escaped",
      input: "a\u200Db\u200Cc\uFEFFd",
      expect: "a[ZWJ]b[ZWNJ]c[BOM]d",
    },
    {
      name: "control characters are escaped visibly",
      input: "line1\u0000line2\u0007bell",
      expect: "line1[NUL]line2[BEL]bell",
      notContain: ["\u0000", "\u0007"],
    },
    {
      name: "newlines and tabs are kept as whitespace",
      input: "a\nb\tc",
      expect: "a b c",
    },
    {
      name: "Hebrew text is preserved",
      input: "מחיקת חשבון",
      expect: "מחיקת חשבון",
    },
    {
      name: "Arabic text is preserved",
      input: "حذف الحساب",
      expect: "حذف الحساب",
    },
    {
      name: "long input is truncated",
      input: "x".repeat(500),
      expect: `${"x".repeat(200)}…`,
    },
    {
      name: "plain text passes through",
      input: "Pay now",
      expect: "Pay now",
    },
  ];
  for (const testCase of cases) {
    test(testCase.name, () => {
      const output = sanitizeUntrusted(testCase.input);
      expect(output).toBe(testCase.expect);
      for (const forbidden of testCase.notContain ?? []) expect(output).not.toContain(forbidden);
    });
  }
});
