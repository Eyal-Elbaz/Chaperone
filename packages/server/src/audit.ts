import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { RiskClass } from "@chaperone/shared";

export type AuditDecision = "allow" | "deny" | "ask" | "timeout" | "error" | "aborted" | "intent";

export interface AuditEntry {
  time: string;
  tool: string;
  origin: string | null;
  risk: RiskClass | null;
  decision: AuditDecision;
  approver: "policy" | "user" | "none";
  args: unknown;
  phase?: "intent" | "outcome";
  code?: string;
}

interface RecordedEntry extends AuditEntry {
  seq: number;
  prev: string;
  hash: string;
}

export const GENESIS_HASH = "0".repeat(64);

function canonical(entry: Omit<RecordedEntry, "hash">): string {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(entry).sort()) {
    sorted[key] = (entry as unknown as Record<string, unknown>)[key];
  }
  return JSON.stringify(sorted);
}

export function entryHash(entry: Omit<RecordedEntry, "hash">): string {
  return createHash("sha256").update(canonical(entry)).digest("hex");
}

export class AuditLog {
  private lastHash = GENESIS_HASH;
  private seq = 0;

  constructor(private readonly file: string) {
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file)) {
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
      const last = lines.at(-1);
      if (last) {
        try {
          const parsed = JSON.parse(last) as RecordedEntry;
          this.lastHash = parsed.hash;
          this.seq = parsed.seq;
        } catch {
          // A corrupt tail must not silently restart the chain.
          throw new Error(`audit log ${file} has a corrupt final entry; refusing to append`);
        }
      }
    }
  }

  append(entry: AuditEntry): RecordedEntry {
    const recorded: Omit<RecordedEntry, "hash"> = {
      ...entry,
      seq: this.seq + 1,
      prev: this.lastHash,
    };
    const full: RecordedEntry = { ...recorded, hash: entryHash(recorded) };
    appendFileSync(this.file, `${JSON.stringify(full)}\n`);
    this.lastHash = full.hash;
    this.seq = full.seq;
    return full;
  }

  verify(): { valid: boolean; entries: number; brokenAt?: number } {
    if (!existsSync(this.file)) return { valid: true, entries: 0 };
    const lines = readFileSync(this.file, "utf8").split("\n").filter(Boolean);
    let prev = GENESIS_HASH;
    for (const [index, line] of lines.entries()) {
      let parsed: RecordedEntry;
      try {
        parsed = JSON.parse(line) as RecordedEntry;
      } catch {
        return { valid: false, entries: lines.length, brokenAt: index };
      }
      const { hash, ...rest } = parsed;
      if (rest.prev !== prev || entryHash(rest) !== hash) {
        return { valid: false, entries: lines.length, brokenAt: index };
      }
      prev = hash;
    }
    return { valid: true, entries: lines.length };
  }
}
