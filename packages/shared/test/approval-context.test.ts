import { describe, expect, test } from "bun:test";
import { namesMismatch } from "../src/approval-context";

describe("namesMismatch", () => {
  const cases: Array<{ name: string; visible: string; expect: boolean }> = [
    { name: "Delete account", visible: "Delete account", expect: false },
    { name: "Delete", visible: "Delete account", expect: false },
    { name: "Delete account", visible: "Delete", expect: false },
    { name: "Delete account", visible: "Cancel", expect: true },
    { name: "Close", visible: "Buy now", expect: true },
    { name: "", visible: "Buy now", expect: false },
    { name: "Buy now", visible: "", expect: false },
    { name: "  BUY   NOW ", visible: "buy now", expect: false },
    { name: "מחיקת חשבון", visible: "מחיקת חשבון", expect: false },
    { name: "מחק", visible: "מחיקת חשבון", expect: false },
    { name: "שלח", visible: "מחק חשבון", expect: true },
  ];
  for (const testCase of cases) {
    test(`name "${testCase.name}" vs visible "${testCase.visible}" -> ${testCase.expect}`, () => {
      expect(namesMismatch(testCase.name, testCase.visible)).toBe(testCase.expect);
    });
  }
});
