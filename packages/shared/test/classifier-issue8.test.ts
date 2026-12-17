import { describe, expect, test } from "bun:test";
import { classifyElement, classifyKey, classifyTypedText } from "../src/classifier";
import { DEFAULT_PATTERNS, matchesAnyPattern, normalizeHebrew } from "../src/patterns";
import type { ElementSignals } from "../src/types";

const base: ElementSignals = { tagName: "div", role: "generic" };

function classify(overrides: Partial<ElementSignals>) {
  return classifyElement({
    signals: { ...base, ...overrides },
    patterns: DEFAULT_PATTERNS,
    currentOrigin: "https://shop.example",
  });
}

describe("Enter in an editable field is commit-class", () => {
  const fields: Array<{ name: string; context: Partial<ElementSignals> }> = [
    { name: "text input", context: { tagName: "input", role: "textbox", inputType: "text" } },
    { name: "email input", context: { tagName: "input", role: "textbox", inputType: "email" } },
    { name: "password input", context: { tagName: "input", role: "textbox", inputType: "password" } },
    { name: "textarea", context: { tagName: "textarea", role: "textbox" } },
    { name: "contenteditable", context: { tagName: "div", role: "textbox", isContentEditable: true } },
  ];
  for (const field of fields) {
    test(`Enter in a ${field.name} (no form) is commit`, () => {
      const context = { ...base, ...field.context } as ElementSignals;
      expect(classifyKey("Enter", context).risk).toBe("commit");
      expect(classifyTypedText("line\n", context).risk).toBe("commit");
    });
  }

  test("Enter on non-editable content stays interact", () => {
    expect(classifyKey("Enter", { ...base }).risk).toBe("interact");
  });
});

describe("commit patterns apply only to buttons, links and submit controls", () => {
  test("a button with a commit label is commit", () => {
    expect(classify({ tagName: "button", role: "button", accessibleName: "Delete account" }).risk).toBe("commit");
  });
  test("a link with a commit label is commit", () => {
    expect(
      classify({ tagName: "a", role: "link", accessibleName: "Confirm payment", href: "https://shop.example/pay" }).risk,
    ).toBe("commit");
  });
  test("a submit input with a commit label is commit", () => {
    expect(classify({ tagName: "input", role: "button", inputType: "submit", accessibleName: "Delete account" }).risk).toBe(
      "commit",
    );
  });
  test("role=button with a commit label is commit", () => {
    expect(classify({ tagName: "div", role: "button", accessibleName: "Pay now" }).risk).toBe("commit");
  });
  test("a heading whose text says Delete account is read", () => {
    expect(classify({ tagName: "h2", role: "heading", accessibleName: "Delete account" }).risk).toBe("read");
  });
  test("a paragraph whose text says Pay now is read", () => {
    expect(classify({ tagName: "p", role: "paragraph", accessibleName: "Pay now" }).risk).toBe("read");
  });
  test("a generic div carrying a commit label is read", () => {
    expect(classify({ tagName: "div", role: "generic", accessibleName: "Delete account" }).risk).toBe("read");
  });
  test("a checkbox carrying a commit label is interact", () => {
    expect(
      classify({ tagName: "input", role: "checkbox", inputType: "checkbox", accessibleName: "Delete all my data" }).risk,
    ).toBe("interact");
  });
});

describe("patterns match on word boundaries", () => {
  const cases: Array<{ label: string; expect: "commit" | "interact" }> = [
    { label: "Delete account", expect: "commit" },
    { label: "Pay now", expect: "commit" },
    { label: "Save changes", expect: "commit" },
    { label: "Save changes and continue", expect: "commit" },
    { label: "Payday deals", expect: "interact" },
    { label: "Undelete", expect: "interact" },
    { label: "Postcode lookup", expect: "interact" },
    { label: "Repayment plan", expect: "interact" },
  ];
  for (const testCase of cases) {
    test(`${testCase.label} -> ${testCase.expect}`, () => {
      expect(classify({ tagName: "button", role: "button", accessibleName: testCase.label }).risk).toBe(testCase.expect);
    });
  }

  test("matchesAnyPattern does not match inside a longer word", () => {
    expect(matchesAnyPattern("payday", ["pay"])).toBeUndefined();
    expect(matchesAnyPattern("pay now", ["pay"])).toBe("pay");
    expect(matchesAnyPattern("Undelete", ["delete"])).toBeUndefined();
    expect(matchesAnyPattern("please delete this", ["delete"])).toBe("delete");
  });

  test("multi-word patterns match with flexible spacing", () => {
    expect(matchesAnyPattern("place   order now", ["place order"])).toBe("place order");
    expect(matchesAnyPattern("sign-up form", ["sign up"])).toBe("sign up");
  });
});

describe("Hebrew normalization and additions", () => {
  test("niqqud is removed", () => {
    expect(normalizeHebrew("מְחַק")).toBe("מחק");
  });
  test("final letter forms are normalized", () => {
    expect(normalizeHebrew("שלום")).toBe("שלומ");
    expect(normalizeHebrew("שלומ")).toBe("שלומ");
  });
  test("a niqqud-decorated Hebrew commit label is commit", () => {
    expect(classify({ tagName: "button", role: "button", accessibleName: "מְחַק חֶשְׁבּוֹן" }).risk).toBe("commit");
  });
  test("new Hebrew commit words are in the list", () => {
    const words = ["הגש", "מחיקה", "העברה", "פרסום", "אישור", "לשלם", "למחוק", "מחיקת חשבון", "עדכון חשבון", "שינוי חשבון", "סגירת חשבון"];
    for (const word of words) {
      expect(DEFAULT_PATTERNS.commit).toContain(word);
      expect(classify({ tagName: "button", role: "button", accessibleName: word }).risk).toBe("commit");
    }
  });
  test("new English commit words are in the list", () => {
    const words = ["delete account", "account change", "update account"];
    for (const word of words) {
      expect(DEFAULT_PATTERNS.commit).toContain(word);
      expect(classify({ tagName: "button", role: "button", accessibleName: word }).risk).toBe("commit");
    }
  });
});
