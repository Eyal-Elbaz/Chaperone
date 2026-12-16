import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface ServerConfig {
  dataDir: string;
  tokenFile: string;
  auditFile: string;
  policyFile: string;
  port: number;
}

export function dataDir(): string {
  const override = process.env.CHAPERONE_DATA_DIR;
  if (override) return override;
  const base = process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return join(base, "chaperone");
}

export function loadConfig(): ServerConfig {
  const dir = dataDir();
  return {
    dataDir: dir,
    tokenFile: join(dir, "token"),
    auditFile: join(dir, "audit.jsonl"),
    policyFile: process.env.CHAPERONE_POLICY ?? join(dir, "policy.json"),
    port: Number(process.env.CHAPERONE_PORT ?? 47100),
  };
}

export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

export function loadOrCreateToken(tokenFile: string): string {
  ensurePrivateDir(join(tokenFile, ".."));
  if (existsSync(tokenFile)) {
    const token = readFileSync(tokenFile, "utf8").trim();
    if (token.length >= 43) return token;
  }
  const token = randomBytes(32).toString("base64url");
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  chmodSync(tokenFile, 0o600);
  return token;
}
