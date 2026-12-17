import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuditLog } from "../src/audit";
import { runToolCall } from "../src/mcp";
import { BridgeError, type ToolCallOutcome } from "../src/bridge";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "chaperone-mcp-audit-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

interface Entry {
  time: string;
  tool: string;
  origin: string | null;
  risk: string | null;
  decision: string;
  approver: string;
  args: unknown;
  phase?: string;
  code?: string;
}

const TOOL = { name: "click", risk: "interact" as const };
const masking = { maskEmail: false, maskPhone: false };

function setup(callTool: (tool: string, args: Record<string, unknown>) => Promise<ToolCallOutcome>) {
  const file = join(tempDir(), "audit.jsonl");
  const audit = new AuditLog(file);
  const deps = {
    bridge: { callTool } as unknown as Parameters<typeof runToolCall>[0]["bridge"],
    audit,
    masking,
  };
  const readEntries = (): Entry[] =>
    readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Entry);
  return { deps, readEntries, audit };
}

const allowOutcome: ToolCallOutcome = {
  ok: true,
  data: {
    meta: { origin: "https://shop.example", risk: "interact", decision: "allow", approver: "policy" },
    result: { clicked: "e1" },
  },
};

describe("MCP audit trail", () => {
  test("an intent entry is written before the action, then an outcome", async () => {
    const { deps, readEntries } = setup(async () => {
      // By the time the action runs, the intent entry must already be on disk.
      const onDisk = readEntries();
      expect(onDisk.length).toBe(1);
      expect(onDisk[0]!.decision).toBe("intent");
      return allowOutcome;
    });
    await runToolCall(deps, TOOL, { reason: "click the button", ref: "e1" });
    const entries = readEntries();
    expect(entries.length).toBe(2);
    expect(entries[0]!.phase).toBe("intent");
    expect(entries[0]!.decision).toBe("intent");
    expect(entries[0]!.tool).toBe("click");
    expect(entries[0]!.risk).toBe("interact");
    expect(entries[1]!.phase).toBe("outcome");
    expect(entries[1]!.decision).toBe("allow");
    expect(entries[1]!.origin).toBe("https://shop.example");
  });

  const failures: Array<{
    name: string;
    error: { code: string; message: string };
    expectDecision: string;
    expectApprover: string;
  }> = [
    {
      name: "policy denial",
      error: { code: "policy-denied", message: "Origin is blocked." },
      expectDecision: "deny",
      expectApprover: "policy",
    },
    {
      name: "user denial",
      error: { code: "approval-denied", message: "The user did not approve this." },
      expectDecision: "deny",
      expectApprover: "user",
    },
    {
      name: "approval timeout",
      error: { code: "approval-timeout", message: "Approval timed out." },
      expectDecision: "timeout",
      expectApprover: "none",
    },
    {
      name: "bridge timeout",
      error: { code: "timeout", message: "No response for click within 120000ms." },
      expectDecision: "timeout",
      expectApprover: "none",
    },
    {
      name: "aborted target change",
      error: { code: "target-changed", message: "The element behind e1 changed while approval was pending." },
      expectDecision: "aborted",
      expectApprover: "none",
    },
    {
      name: "aborted content-script change check",
      error: { code: "click-failed", message: "target changed since approval (name ...)" },
      expectDecision: "aborted",
      expectApprover: "none",
    },
    {
      name: "generic error",
      error: { code: "extension-not-connected", message: "The Chaperone extension is not connected." },
      expectDecision: "error",
      expectApprover: "none",
    },
  ];
  for (const testCase of failures) {
    test(`${testCase.name} is audited`, async () => {
      const { deps, readEntries } = setup(async () => ({ ok: false, error: testCase.error }));
      const result = await runToolCall(deps, TOOL, { reason: "do the thing", ref: "e1" });
      expect(result.isError).toBe(true);
      const entries = readEntries();
      expect(entries.length).toBe(2);
      expect(entries[0]!.phase).toBe("intent");
      const outcome = entries[1]!;
      expect(outcome.phase).toBe("outcome");
      expect(outcome.decision).toBe(testCase.expectDecision);
      expect(outcome.approver).toBe(testCase.expectApprover);
      expect(outcome.code).toBe(testCase.error.code);
    });
  }

  test("a bridge exception is audited as an error", async () => {
    const { deps, readEntries } = setup(async () => {
      throw new BridgeError("extension-not-connected", "not connected");
    });
    const result = await runToolCall(deps, TOOL, { reason: "do it", ref: "e1" });
    expect(result.isError).toBe(true);
    const entries = readEntries();
    expect(entries[1]!.decision).toBe("error");
    expect(entries[1]!.code).toBe("extension-not-connected");
  });

  test("an unexpected exception is audited as an internal error", async () => {
    const { deps, readEntries } = setup(async () => {
      throw new Error("boom");
    });
    const result = await runToolCall(deps, TOOL, { reason: "do it", ref: "e1" });
    expect(result.isError).toBe(true);
    const entries = readEntries();
    expect(entries[1]!.decision).toBe("error");
    expect(entries[1]!.code).toBe("internal");
  });

  test("secrets in arguments are redacted in both intent and outcome entries", async () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const { deps, readEntries } = setup(async () => allowOutcome);
    await runToolCall(deps, { name: "type", risk: "write" }, { reason: "fill", ref: "e1", text: jwt });
    const raw = readFileSync(join(dirs.at(-1)!, "audit.jsonl"), "utf8");
    expect(raw).not.toContain(jwt);
    const entries = readEntries();
    expect(entries[0]!.args).toEqual({ reason: "fill", ref: "e1", text: "[redacted:jwt]" });
    expect(entries[1]!.args).toEqual({ reason: "fill", ref: "e1", text: "[redacted:jwt]" });
  });
});
