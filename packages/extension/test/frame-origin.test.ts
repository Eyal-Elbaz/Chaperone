import { describe, expect, test } from "bun:test";
import { verifyFrameOrigin } from "../src/background/frame-origin";

describe("verifyFrameOrigin", () => {
  test("accepts a reply from the tab's own origin", () => {
    expect(() => verifyFrameOrigin("https://shop.example", "https://shop.example")).not.toThrow();
  });

  test("accepts a reply without an origin field (older content script)", () => {
    expect(() => verifyFrameOrigin(undefined, "https://shop.example")).not.toThrow();
  });

  test("rejects a reply from a sub-frame origin", () => {
    expect(() => verifyFrameOrigin("http://localhost:4173", "http://127.0.0.1:4173")).toThrow(/does not match/);
  });

  test("rejects a reply from any other origin", () => {
    expect(() => verifyFrameOrigin("https://evil.test", "https://shop.example")).toThrow();
  });
});
