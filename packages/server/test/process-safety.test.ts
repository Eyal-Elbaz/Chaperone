import { describe, expect, test } from "bun:test";
import { installProcessSafety } from "../src/process-safety";

describe("process safety", () => {
  test("unhandled rejections are logged and not rethrown", () => {
    const listeners: Record<string, (reason: unknown) => void> = {};
    const fakeProc = {
      on(event: string, callback: (reason: unknown) => void) {
        listeners[event] = callback;
        return fakeProc;
      },
    };
    const logs: string[] = [];
    installProcessSafety(
      (line) => logs.push(line),
      fakeProc as unknown as Pick<NodeJS.Process, "on">,
    );
    expect(typeof listeners.unhandledRejection).toBe("function");
    expect(() => listeners.unhandledRejection!(new Error("boom"))).not.toThrow();
    expect(logs.join("\n")).toContain("unhandled rejection");
    expect(logs.join("\n")).toContain("boom");
    listeners.unhandledRejection!("a plain string reason");
    expect(logs.join("\n")).toContain("a plain string reason");
  });
});
