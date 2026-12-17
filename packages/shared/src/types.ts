export type RiskClass = "read" | "interact" | "write" | "commit" | "navigation";

export type OriginMode = "block" | "read-only" | "ask" | "allow";

export type Decision = "allow" | "deny" | "ask";

export interface OriginPolicy {
  mode: OriginMode;
  allowCommit: boolean;
}

export interface RateLimitRule {
  max: number;
  windowMs: number;
}

export interface MaskingOptions {
  maskEmail: boolean;
  maskPhone: boolean;
}

export interface PatternLists {
  commit: string[];
  write: string[];
  interact: string[];
  injection: string[];
}

export interface PolicyConfig {
  version: 1;
  idleTimeoutMs: number;
  approvalTimeoutMs: number;
  approvalGrantMinutes: number;
  defaultOrigin: OriginPolicy;
  origins: Record<string, OriginPolicy>;
  rateLimits: {
    default: RateLimitRule;
    perTool: Record<string, RateLimitRule>;
  };
  masking: MaskingOptions;
  patterns: PatternLists;
  snapshotMaxChars: number;
}

export interface AttachedTabInfo {
  tabId: number;
  windowId: number;
  url: string;
  title: string;
  origin: string;
  attachedAt: number;
}

export interface FormSignals {
  action?: string;
  method?: string;
  label?: string;
  hasSensitiveInputs?: boolean;
  isSearch?: boolean;
}

export interface ElementSignals {
  tagName: string;
  role: string;
  accessibleName?: string;
  inputType?: string;
  autocomplete?: string;
  isContentEditable?: boolean;
  href?: string;
  disabled?: boolean;
  form?: FormSignals;
  /** Label of the nearest enclosing section/fieldset/region, when one exists. */
  sectionLabel?: string;
}

export interface RiskAssessment {
  risk: RiskClass;
  reasons: string[];
}

export interface RefEntry {
  ref: string;
  role: string;
  name: string;
  label: string;
  risk: RiskClass;
  signals: ElementSignals;
  /** Signals that produced the risk classification, shown in approvals. */
  reasons?: string[];
}

export interface RefTableData {
  seq: number;
  url: string;
  origin: string;
  entries: Record<string, RefEntry>;
}

export interface ApprovalGrant {
  origin: string;
  risk: RiskClass;
  expiresAt: number;
}

export interface PolicyOutcome {
  decision: Decision;
  code: string;
  explanation: string;
  risk: RiskClass;
}

export interface SnapshotNode {
  ref?: string;
  role: string;
  name?: string;
  value?: string;
  level?: number;
  checked?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  hidden?: boolean;
  children?: SnapshotNode[];
}

export interface ApprovalContext {
  origin: string;
  role: string;
  name: string;
  visibleText: string;
  /** True when the accessible name and the visible text disagree, which can hide a spoofed label. */
  nameMismatch: boolean;
  formTarget?: string;
  /** Human-readable signals that produced the risk classification. */
  reasons?: string[];
}

export interface ApprovalRequest {
  id: string;
  origin: string;
  risk: RiskClass;
  action: string;
  targetLabel: string;
  reason: string;
  requestedAt: number;
  timeoutMs: number;
  grantMinutes: number;
  context?: ApprovalContext;
}

export interface ApprovalResponse {
  id: string;
  approved: boolean;
  grantMinutes?: number;
  /** Set when the user denies and flags the target label as commit-class. */
  markAsCommit?: boolean;
}

/** Target description sent to the optional local LLM classifier. */
export interface LlmTarget {
  origin?: string;
  role: string;
  name: string;
  visibleText: string;
  sectionLabel?: string;
  formTarget?: string;
}
