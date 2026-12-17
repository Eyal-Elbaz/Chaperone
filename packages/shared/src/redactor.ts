import type { MaskingOptions } from "./types";

export interface RedactionOptions extends MaskingOptions {
  maxLength?: number;
}

export interface FieldMaskInput {
  inputType?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
  placeholder?: string;
  tagName?: string;
  isContentEditable?: boolean;
}

export interface Finding {
  kind: "injection" | "hidden-text" | "untrusted-content";
  detail: string;
}

interface SecretPattern {
  label: string;
  regex: RegExp;
}

const SECRET_PATTERNS: SecretPattern[] = [
  { label: "jwt", regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g },
  { label: "aws-access-key", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { label: "github-token", regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { label: "slack-token", regex: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { label: "google-api-key", regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { label: "stripe-key", regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g },
  { label: "anthropic-key", regex: /\bsk-ant-[A-Za-z0-9_-]{10,}\b/g },
  { label: "openai-key", regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { label: "npm-token", regex: /\bnpm_[A-Za-z0-9]{20,}\b/g },
  { label: "bearer-token", regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi },
  { label: "private-key", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { label: "basic-auth", regex: /\bBasic\s+[A-Za-z0-9+/=]{12,}/g },
];

const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_REGEX = /(?<![\w+])(?:\+?\d[\d\s().-]{6,}\d)(?![\w])/g;

const SENSITIVE_NAME = /(pass(word|wd)?|secret|token|api[-_]?key|auth|cvv|cvc|ssn|social[-_]?security|credit[-_]?card|card[-_]?number)/i;
const SENSITIVE_AUTOCOMPLETE = /^(cc-|current-password|new-password|one-time-code)/i;

export function maskValue(value: string, label: string): string {
  return `[redacted:${label}]`;
}

export function fieldMaskLabel(input: FieldMaskInput): string | undefined {
  const type = (input.inputType ?? "").toLowerCase();
  if (type === "password") return "password";
  if (type === "file") return "file";
  const autocomplete = (input.autocomplete ?? "").toLowerCase();
  if (SENSITIVE_AUTOCOMPLETE.test(autocomplete)) {
    return autocomplete.startsWith("cc-") ? "card" : autocomplete;
  }
  const descriptor = `${input.name ?? ""} ${input.id ?? ""} ${input.placeholder ?? ""}`;
  if (SENSITIVE_NAME.test(descriptor)) return "sensitive-field";
  return undefined;
}

export function redactText(text: string, options: RedactionOptions = { maskEmail: false, maskPhone: false }): string {
  let output = text;
  for (const { label, regex } of SECRET_PATTERNS) {
    output = output.replace(regex, () => `[redacted:${label}]`);
  }
  if (options.maskEmail) {
    output = output.replace(EMAIL_REGEX, () => "[redacted:email]");
  }
  if (options.maskPhone) {
    output = output.replace(PHONE_REGEX, (match) => {
      const digits = match.replace(/\D/g, "");
      return digits.length >= 7 ? "[redacted:phone]" : match;
    });
  }
  if (options.maxLength !== undefined && output.length > options.maxLength) {
    output = `${output.slice(0, options.maxLength)}…[truncated]`;
  }
  return output;
}

export function redactValue(value: unknown, options: RedactionOptions, depth = 0): unknown {
  if (depth > 10) return "[redacted:deep]";
  if (typeof value === "string") return redactText(value, options);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, options, depth + 1));
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = redactValue(entry, options, depth + 1);
    }
    return result;
  }
  return value;
}

export function untrustedBlock(source: string, content: string): string {
  const safeSource = source.replace(/[<>\n"]/g, "");
  const safeContent = content.replace(/<\/?untrusted_data/gi, (match) => match.replace("<", "‹"));
  return `<untrusted_data source="${safeSource}">\n${safeContent}\n</untrusted_data>`;
}

/**
 * Finding details come from page text. Angle brackets and newlines are
 * neutralized so a detail cannot close the findings block, forge another
 * entry, or inject markup into the surrounding agent-facing text.
 */
export function neutralizeFindingDetail(detail: string): string {
  return detail
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/</g, "‹")
    .replace(/>/g, "›");
}

export function formatFindings(findings: Finding[]): string {
  if (findings.length === 0) return "";
  const lines = findings.map((finding) => `- [${finding.kind}] ${neutralizeFindingDetail(finding.detail)}`);
  return `\n<findings note="heuristic only, not a security boundary">\n${lines.join("\n")}\n</findings>`;
}
