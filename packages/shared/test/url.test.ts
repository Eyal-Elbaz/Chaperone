import { describe, expect, test } from "bun:test";
import { sanitizeUrlForApproval, stripQueryAndFragment } from "../src/url";

describe("stripQueryAndFragment", () => {
  const cases: Array<{ input: string; expect: string }> = [
    { input: "https://shop.example/cart?token=secret&x=1", expect: "https://shop.example/cart" },
    { input: "https://shop.example/cart#section-2", expect: "https://shop.example/cart" },
    { input: "https://shop.example/cart?token=secret#frag", expect: "https://shop.example/cart" },
    { input: "https://shop.example/", expect: "https://shop.example/" },
    { input: "https://user:pass@shop.example/cart?token=secret", expect: "https://shop.example/cart" },
    { input: "http://127.0.0.1:4173/index.html?data=stolen", expect: "http://127.0.0.1:4173/index.html" },
  ];
  for (const testCase of cases) {
    test(testCase.input, () => {
      expect(stripQueryAndFragment(testCase.input)).toBe(testCase.expect);
    });
  }
});

describe("sanitizeUrlForApproval", () => {
  test("keeps the full path, query and fragment", () => {
    expect(sanitizeUrlForApproval("http://127.0.0.1:4173/index.html?data=stolen#top")).toBe(
      "http://127.0.0.1:4173/index.html?data=stolen#top",
    );
  });

  test("removes credentials", () => {
    const sanitized = sanitizeUrlForApproval("https://alice:hunter2@shop.example/checkout?x=1");
    expect(sanitized).toBe("https://shop.example/checkout?x=1");
    expect(sanitized).not.toContain("alice");
    expect(sanitized).not.toContain("hunter2");
  });

  test("redacts secret-looking values in the query", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const sanitized = sanitizeUrlForApproval(`https://shop.example/cb?token=${jwt}&ok=1`);
    expect(sanitized).not.toContain(jwt);
    expect(sanitized).toContain("[redacted:jwt]");
    expect(sanitized).toContain("ok=1");
  });

  test("strips invisible characters", () => {
    const sanitized = sanitizeUrlForApproval("https://shop.example/a\u202Eb");
    expect(sanitized).not.toContain("\u202E");
  });
});
