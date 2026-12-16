import { z } from "zod";
import { DEFAULT_PATTERNS } from "./patterns";
import type { PolicyConfig } from "./types";

export const originModeSchema = z.enum(["block", "read-only", "ask", "allow"]);
export const riskClassSchema = z.enum(["read", "interact", "write", "commit", "navigation"]);

export const originPolicySchema = z
  .object({
    mode: originModeSchema,
    allowCommit: z.boolean().default(false),
  })
  .strict();

export const rateLimitRuleSchema = z
  .object({
    max: z.number().int().positive(),
    windowMs: z.number().int().positive(),
  })
  .strict();

export const maskingSchema = z
  .object({
    maskEmail: z.boolean().default(false),
    maskPhone: z.boolean().default(false),
  })
  .strict();

export const patternsSchema = z
  .object({
    commit: z.array(z.string().min(1)),
    write: z.array(z.string().min(1)),
    interact: z.array(z.string().min(1)),
    injection: z.array(z.string().min(1)),
  })
  .strict();

export const policyConfigSchema = z
  .object({
    version: z.literal(1),
    idleTimeoutMs: z.number().int().min(0).default(15 * 60 * 1000),
    approvalTimeoutMs: z.number().int().min(0).default(60 * 1000),
    approvalGrantMinutes: z.number().int().min(0).default(10),
    defaultOrigin: originPolicySchema.default({ mode: "read-only", allowCommit: false }),
    origins: z.record(z.string(), originPolicySchema).default({}),
    rateLimits: z
      .object({
        default: rateLimitRuleSchema.default({ max: 120, windowMs: 60_000 }),
        perTool: z.record(z.string(), rateLimitRuleSchema).default({}),
      })
      .default({ default: { max: 120, windowMs: 60_000 }, perTool: {} }),
    masking: maskingSchema.default({ maskEmail: false, maskPhone: false }),
    patterns: patternsSchema.default(DEFAULT_PATTERNS),
    snapshotMaxChars: z.number().int().positive().default(30_000),
  })
  .strict();

export const DEFAULT_POLICY: PolicyConfig = policyConfigSchema.parse({
  version: 1,
  origins: {
    // The local fixture site is the only origin allowed to commit in the demo.
    "http://127.0.0.1:4173": { mode: "ask", allowCommit: true },
  },
});

export function parsePolicy(raw: unknown): PolicyConfig {
  return policyConfigSchema.parse(raw);
}

export function safeParsePolicy(raw: unknown) {
  return policyConfigSchema.safeParse(raw);
}
