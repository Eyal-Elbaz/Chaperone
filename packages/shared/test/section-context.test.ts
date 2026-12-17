import { describe, expect, test } from "bun:test";
import { classifyElement } from "../src/classifier";
import { DEFAULT_PATTERNS } from "../src/patterns";
import type { ElementSignals } from "../src/types";

const base: ElementSignals = { tagName: "button", role: "button", inputType: "button" };

function classify(overrides: Partial<ElementSignals>) {
  return classifyElement({
    signals: { ...base, ...overrides },
    patterns: DEFAULT_PATTERNS,
    currentOrigin: "https://shop.example",
  });
}

describe("surrounding section context", () => {
  test("a generic Continue button inside a Delete account section is commit", () => {
    const result = classify({ accessibleName: "Continue", sectionLabel: "Delete account" });
    expect(result.risk).toBe("commit");
    expect(result.reasons.some((reason) => reason.includes("section"))).toBe(true);
    expect(result.reasons.join(" ").toLowerCase()).toContain("delete account");
  });

  test("a link inside a Payment section is commit", () => {
    const result = classify({
      tagName: "a",
      role: "link",
      accessibleName: "Continue",
      href: "https://shop.example/next",
      sectionLabel: "Payment",
    });
    expect(result.risk).toBe("commit");
  });

  test("a benign section label does not escalate", () => {
    const result = classify({ accessibleName: "Continue", sectionLabel: "Help center" });
    expect(result.risk).toBe("interact");
  });

  test("section context does not make read-only content commit", () => {
    const result = classifyElement({
      signals: { tagName: "h2", role: "heading", accessibleName: "Summary", sectionLabel: "Delete account" },
      patterns: DEFAULT_PATTERNS,
      currentOrigin: "https://shop.example",
    });
    expect(result.risk).toBe("read");
  });

  test("the target's own label still wins with its own reason", () => {
    const result = classify({ accessibleName: "Delete account", sectionLabel: "Payment" });
    expect(result.risk).toBe("commit");
    expect(result.reasons.some((reason) => reason.includes("target label"))).toBe(true);
  });
});
