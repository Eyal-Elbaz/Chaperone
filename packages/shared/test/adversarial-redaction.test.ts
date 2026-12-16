import { describe, expect, test } from "bun:test";
import { redactValue, fieldMaskLabel, redactText } from "../src/redactor";

const noMask = { maskEmail: false, maskPhone: false };

describe("adversarial redaction", () => {
  test("a bare card number is not caught by redactText", () => {
    // Documents why the executor must mask by field type, not only by regex.
    expect(redactText("4111111111111111", noMask)).toBe("4111111111111111");
  });

  test("redactValue alone leaves a card number intact", () => {
    expect(JSON.stringify(redactValue({ text: "4111111111111111" }, noMask))).toContain("4111111111111111");
  });

  test("fieldMaskLabel identifies a card field by autocomplete", () => {
    expect(fieldMaskLabel({ inputType: "text", autocomplete: "cc-number" })).toBe("card");
  });

  test("fieldMaskLabel identifies a password field", () => {
    expect(fieldMaskLabel({ inputType: "password" })).toBe("password");
  });

  test("fieldMaskLabel misses a card number typed into a plain text field", () => {
    // If the page's card input has no cc-* autocomplete and no telling name,
    // the typed value is only protected by the generic secret regexes.
    expect(fieldMaskLabel({ inputType: "text", autocomplete: "", name: "q" })).toBeUndefined();
  });

  test("a JWT nested in an object is redacted", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const output = JSON.stringify(redactValue({ deep: { list: [jwt] } }, noMask));
    expect(output).not.toContain(jwt);
    expect(output).toContain("[redacted:jwt]");
  });
});
