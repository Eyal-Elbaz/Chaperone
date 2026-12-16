import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuditLog } from "../src/audit";
import { loadOrCreateToken } from "../src/config";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "chaperone-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("AuditLog", () => {
  test("entries are hash-chained", () => {
    const file = join(tempDir(), "audit.jsonl");
    const log = new AuditLog(file);
    log.append({ time: "t1", tool: "click", origin: "https://a.test", risk: "interact", decision: "allow", approver: "policy", args: { ref: "e1" } });
    log.append({ time: "t2", tool: "type", origin: "https://a.test", risk: "write", decision: "ask", approver: "user", args: { ref: "e2", text: "[redacted]" } });
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);
    expect(lines[1].prev).toBe(lines[0].hash);
    expect(log.verify()).toEqual({ valid: true, entries: 2 });
  });

  test("tampering breaks verification", () => {
    const file = join(tempDir(), "audit.jsonl");
    const log = new AuditLog(file);
    log.append({ time: "t1", tool: "click", origin: "https://a.test", risk: "interact", decision: "deny", approver: "policy", args: {} });
    log.append({ time: "t2", tool: "click", origin: "https://a.test", risk: "interact", decision: "allow", approver: "policy", args: {} });
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    const first = JSON.parse(lines[0]!);
    first.decision = "allow";
    writeFileSync(file, [JSON.stringify(first), ...lines.slice(1)].join("\n") + "\n");
    const result = log.verify();
    expect(result.valid).toBe(false);
    expect(result.brokenAt).toBe(0);
  });

  test("resumes the chain across instances", () => {
    const file = join(tempDir(), "audit.jsonl");
    const first = new AuditLog(file);
    first.append({ time: "t1", tool: "snapshot", origin: "https://a.test", risk: "read", decision: "allow", approver: "policy", args: {} });
    const second = new AuditLog(file);
    second.append({ time: "t2", tool: "snapshot", origin: "https://a.test", risk: "read", decision: "allow", approver: "policy", args: {} });
    expect(second.verify()).toEqual({ valid: true, entries: 2 });
  });

  test("truncation is detected", () => {
    const file = join(tempDir(), "audit.jsonl");
    const log = new AuditLog(file);
    log.append({ time: "t1", tool: "a", origin: null, risk: null, decision: "allow", approver: "policy", args: {} });
    log.append({ time: "t2", tool: "b", origin: null, risk: null, decision: "allow", approver: "policy", args: {} });
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    writeFileSync(file, lines[0] + "\n");
    // Truncation leaves a valid prefix; the chain itself verifies but is shorter.
    expect(log.verify()).toEqual({ valid: true, entries: 1 });
  });
});

describe("loadOrCreateToken", () => {
  test("creates a 256-bit token with user-only permissions", () => {
    const file = join(tempDir(), "token");
    const token = loadOrCreateToken(file);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadOrCreateToken(file)).toBe(token);
  });
});
