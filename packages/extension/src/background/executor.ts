import {
  RateLimiter,
  classifyKey,
  classifyNavigation,
  classifyTypedText,
  evaluatePolicy,
  fieldMaskLabel,
  maxRisk,
  namesMismatch,
  originPolicyFor,
  redactText,
  sanitizeUrlForApproval,
  stripQueryAndFragment,
  untrustedBlock,
  formatFindings,
  type ApprovalContext,
  type ApprovalRequest,
  type LlmTarget,
  type MaskingOptions,
  type PolicyConfig,
  type RiskClass,
  type ToolMeta,
} from "@chaperone/shared";
import type { ContentRequest, ContentResponse } from "../content/content";
import { requestApproval } from "./approvals";
import { approvedFingerprint, clearApproved, recordApproved, stripAgentFingerprint } from "./approved-targets";
import { addCommitPattern, addGrant, addTaint, loadGrants, loadTaint } from "./policy-state";
import type { AttachedTab } from "./tabs";

export class ToolCallError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface ExecutorDeps {
  tabs: () => AttachedTab[];
  policy: () => Promise<PolicyConfig>;
  masking: () => Promise<MaskingOptions>;
  sendToTab: (tabId: number, request: ContentRequest) => Promise<ContentResponse>;
  limiter: RateLimiter;
  /** Records the links seen in a snapshot so later navigation can tell a typed URL from a known link. */
  recordLinks: (tabId: number, urls: string[]) => void;
  /** True when the URL appeared as a link in the tab's last snapshot. */
  knownLink: (tabId: number, url: string) => boolean;
  /** Optional local LLM classifier; suggestions can only raise the risk. */
  llmClassify?: (target: LlmTarget) => Promise<{ risk: RiskClass; reason: string } | undefined>;
}

export type ExecutorOutcome =
  | { ok: true; data: { meta: ToolMeta; result: unknown } }
  | { ok: false; error: { code: string; message: string } };

function defaultTab(tabs: AttachedTab[], requested?: number): AttachedTab {
  if (requested !== undefined) {
    const found = tabs.find((tab) => tab.tabId === requested);
    if (!found) throw new ToolCallError("tab-not-attached", `Tab ${requested} is not attached. Attach it from the extension UI first.`);
    return found;
  }
  if (tabs.length === 0) throw new ToolCallError("no-tabs", "No tabs are attached. Attach one from the extension UI first.");
  if (tabs.length > 1) throw new ToolCallError("ambiguous-tab", "More than one tab is attached; pass tab explicitly.");
  return tabs[0]!;
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new ToolCallError("invalid-args", `Missing required string argument "${key}".`);
  }
  return value;
}

async function gate(
  deps: ExecutorDeps,
  origin: string,
  risk: RiskClass,
  action: string,
  targetLabel: string,
  reason: string,
  navigationTarget?: string,
  context?: ApprovalContext,
): Promise<{ meta: ToolMeta } | { error: { code: string; message: string } }> {
  const policy = await deps.policy();
  const grants = await loadGrants();
  const taint = await loadTaint();
  const outcome = evaluatePolicy({
    origin,
    risk,
    policy,
    grants,
    taint: { sourceOrigins: taint },
    navigationTarget,
  });
  if (outcome.decision === "allow") {
    return { meta: { origin, risk: outcome.risk, decision: "allow", approver: "policy" } };
  }
  if (outcome.decision === "deny") {
    return {
      error: {
        code: "policy-denied",
        message: `${outcome.explanation} (${outcome.code})`,
      },
    };
  }
  const originPolicy = originPolicyFor(policy, origin);
  const request: ApprovalRequest = {
    id: crypto.randomUUID(),
    origin,
    risk,
    action,
    targetLabel,
    reason,
    requestedAt: Date.now(),
    timeoutMs: policy.approvalTimeoutMs,
    grantMinutes: policy.approvalGrantMinutes,
    context,
  };
  const decision = await requestApproval(request);
  if (!decision.approved) {
    if (decision.markAsCommit && risk !== "commit" && risk !== "navigation") {
      const label = context?.name || targetLabel;
      if (label) await addCommitPattern(label);
    }
    if (decision.timedOut) {
      return {
        error: {
          code: "approval-timeout",
          message: `The approval request for this ${risk} action on ${origin} timed out without an answer.`,
        },
      };
    }
    return { error: { code: "approval-denied", message: `The user did not approve this ${risk} action on ${origin}.` } };
  }
  if (decision.grantMinutes && decision.grantMinutes > 0 && risk !== "commit" && risk !== "navigation") {
    await addGrant(origin, risk, decision.grantMinutes);
  }
  return { meta: { origin, risk, decision: "ask", approver: "user" } };
}

function approvalContextFor(origin: string, described: Extract<ContentResponse, { op: "describe" }>): ApprovalContext {
  const visibleText = described.fingerprint.visibleText.replace(/\s+/g, " ").trim().slice(0, 200);
  const name = described.entry.name;
  return {
    origin,
    role: described.entry.role,
    name,
    visibleText,
    nameMismatch: namesMismatch(name, visibleText),
    formTarget: described.fingerprint.formAction || undefined,
    reasons: described.entry.reasons,
  };
}

/**
 * Consults the optional local LLM classifier and applies its suggestion only
 * when it raises the deterministic risk. The suggestion is labeled in the
 * approval reasons; it can never lower a classification or auto-approve, and
 * failures/timeouts are ignored.
 */
async function applyLlmEscalation(
  deps: ExecutorDeps,
  origin: string,
  described: Extract<ContentResponse, { op: "describe" }>,
): Promise<void> {
  if (!deps.llmClassify) return;
  if (described.entry.risk === "commit") return;
  const target: LlmTarget = {
    origin,
    role: described.entry.role,
    name: described.entry.name,
    visibleText: described.fingerprint.visibleText,
    sectionLabel: described.signals.sectionLabel,
    formTarget: described.fingerprint.formAction || undefined,
  };
  let suggestion: { risk: RiskClass; reason: string } | undefined;
  try {
    suggestion = await deps.llmClassify(target);
  } catch {
    suggestion = undefined;
  }
  if (!suggestion) return;
  const escalated = maxRisk(described.entry.risk, suggestion.risk);
  if (escalated === described.entry.risk) return;
  described.entry.risk = escalated;
  described.entry.reasons = [...(described.entry.reasons ?? []), `LLM-suggested (local model): ${suggestion.reason}`];
}

function checkRate(deps: ExecutorDeps, tool: string, policy: PolicyConfig): void {
  const rule = policy.rateLimits.perTool[tool] ?? policy.rateLimits.default;
  const result = deps.limiter.check(tool, rule.max, rule.windowMs);
  if (!result.allowed) {
    throw new ToolCallError("rate-limited", `Rate limit for ${tool} exceeded; retry in ${Math.ceil(result.retryAfterMs / 1000)}s.`);
  }
}

async function describeRef(
  deps: ExecutorDeps,
  tabId: number,
  ref: string,
  policy: PolicyConfig,
): Promise<Extract<ContentResponse, { op: "describe" }>> {
  const described = await deps.sendToTab(tabId, { op: "describe", ref, patterns: policy.patterns });
  if (!described.ok || described.op !== "describe") {
    throw new ToolCallError("ref-invalid", !described.ok ? described.error : "unexpected response");
  }
  return described;
}

async function assertRiskUnchanged(
  deps: ExecutorDeps,
  tabId: number,
  ref: string,
  approved: Extract<ContentResponse, { op: "describe" }>,
  policy: PolicyConfig,
  approvedRisk: RiskClass = approved.entry.risk,
): Promise<void> {
  const current = await describeRef(deps, tabId, ref, policy);
  const order: RiskClass[] = ["read", "interact", "write", "navigation", "commit"];
  if (order.indexOf(current.entry.risk) > order.indexOf(approvedRisk)) {
    throw new ToolCallError(
      "target-changed",
      `The element behind ${ref} changed from ${approvedRisk} to ${current.entry.risk} while approval was pending; take a fresh snapshot and retry.`,
    );
  }
  // Same risk is not enough: the page could have swapped in a different
  // element of the same class. Compare what the element actually is.
  const before = approved.fingerprint;
  const after = current.fingerprint;
  const changed: string[] = [];
  if (before.nodeId !== after.nodeId) changed.push("node identity");
  if (before.role !== after.role) changed.push(`role ${before.role} -> ${after.role}`);
  if (before.name !== after.name) changed.push(`name "${before.name}" -> "${after.name}"`);
  if (before.formAction !== after.formAction) changed.push(`form target ${before.formAction} -> ${after.formAction}`);
  if (changed.length > 0) {
    throw new ToolCallError(
      "target-changed",
      `The element behind ${ref} changed while approval was pending (${changed.join(", ")}); take a fresh snapshot and retry.`,
    );
  }
}

export async function executeTool(
  deps: ExecutorDeps,
  tool: string,
  args: Record<string, unknown>,
): Promise<ExecutorOutcome> {
  try {
    // Fingerprint-shaped fields from the agent are dropped: only the
    // background's own record of what the user approved may drive an action.
    const result = await dispatch(deps, tool, stripAgentFingerprint(args));
    return { ok: true, data: result };
  } catch (error) {
    if (error instanceof ToolCallError) {
      return { ok: false, error: { code: error.code, message: error.message } };
    }
    return { ok: false, error: { code: "internal", message: error instanceof Error ? error.message : String(error) } };
  }
}

async function dispatch(
  deps: ExecutorDeps,
  tool: string,
  args: Record<string, unknown>,
): Promise<{ meta: ToolMeta; result: unknown }> {
  const reason = requireString(args, "reason").trim();
  if (reason.length < 3) throw new ToolCallError("invalid-args", "reason must be a short non-empty explanation.");
  const policy = await deps.policy();
  const masking = await deps.masking();
  const tabs = deps.tabs();

  switch (tool) {
    case "list_attached_tabs": {
      checkRate(deps, tool, policy);
      const summary = tabs.map((tab) => ({
        tabId: tab.tabId,
        title: tab.title,
        url: stripQueryAndFragment(tab.url),
        origin: tab.origin,
        mode: originPolicyFor(policy, tab.origin).mode,
        allowCommit: originPolicyFor(policy, tab.origin).allowCommit,
      }));
      return {
        meta: { origin: "chrome-extension://self", risk: "read", decision: "allow", approver: "policy" },
        result: summary,
      };
    }
    case "detach": {
      checkRate(deps, tool, policy);
      const tab = defaultTab(tabs, args.tab as number | undefined);
      return {
        meta: { origin: tab.origin, risk: "read", decision: "allow", approver: "policy" },
        result: { detached: tab.tabId },
      };
    }
    case "navigate": {
      checkRate(deps, tool, policy);
      const tab = defaultTab(tabs, args.tab as number | undefined);
      const url = requireString(args, "url");
      let target: URL;
      try {
        target = new URL(url);
      } catch {
        throw new ToolCallError("invalid-args", "url must be absolute.");
      }
      if (target.protocol !== "http:" && target.protocol !== "https:") {
        throw new ToolCallError("invalid-args", "Only http(s) URLs can be navigated.");
      }
      const crossOrigin = target.origin !== tab.origin;
      const knownLink = deps.knownLink(tab.tabId, target.toString());
      const risk: RiskClass = classifyNavigation({ crossOrigin, knownLink }).risk;
      const gateResult = await gate(
        deps,
        tab.origin,
        risk,
        `navigate ${tab.tabId}`,
        sanitizeUrlForApproval(target.toString()),
        reason,
        crossOrigin ? target.origin : undefined,
      );
      if ("error" in gateResult) throw new ToolCallError(gateResult.error.code, gateResult.error.message);
      const hasPermission = await chrome.permissions.contains({
        origins: [`${target.protocol}//${target.hostname}/*`],
      });
      if (!hasPermission) {
        throw new ToolCallError(
          "origin-permission-missing",
          `The extension has no host permission for ${target.origin}. The user must attach or grant that origin.`,
        );
      }
      await chrome.tabs.update(tab.tabId, { url: target.toString() });
      return { meta: gateResult.meta, result: { navigated: stripQueryAndFragment(target.toString()), crossOrigin } };
    }
    case "snapshot": {
      checkRate(deps, tool, policy);
      const tab = defaultTab(tabs, args.tab as number | undefined);
      const response = await deps.sendToTab(tab.tabId, {
        op: "snapshot",
        masking,
        maxChars: policy.snapshotMaxChars,
        patterns: policy.patterns,
      });
      if (!response.ok || response.op !== "snapshot") {
        throw new ToolCallError("snapshot-failed", !response.ok ? response.error : "unexpected response");
      }
      await addTaint(tab.origin);
      deps.recordLinks(
        tab.tabId,
        Object.values(response.entries)
          .map((entry) => entry.signals.href)
          .filter((href): href is string => typeof href === "string"),
      );
      const header = `Tab ${tab.tabId} ${tab.origin}${response.truncated ? " (truncated)" : ""}\n${response.text}`;
      const body = `${untrustedBlock(stripQueryAndFragment(tab.url), header)}${formatFindings(
        response.findings.map((finding) => ({ kind: "injection" as const, detail: finding })),
      )}`;
      return {
        meta: { origin: tab.origin, risk: "read", decision: "allow", approver: "policy" },
        result: body,
      };
    }
    case "click": {
      checkRate(deps, tool, policy);
      const tab = defaultTab(tabs, args.tab as number | undefined);
      const ref = requireString(args, "ref");
      const described = await describeRef(deps, tab.tabId, ref, policy);
      await applyLlmEscalation(deps, tab.origin, described);
      const gateResult = await gate(
        deps,
        tab.origin,
        described.entry.risk,
        `click ${ref}`,
        described.entry.label,
        reason,
        undefined,
        approvalContextFor(tab.origin, described),
      );
      if ("error" in gateResult) throw new ToolCallError(gateResult.error.code, gateResult.error.message);
      // The approved fingerprint is recorded here, by the background, and the
      // action is verified against that record inside the acting call.
      recordApproved(tab.tabId, ref, described.fingerprint);
      const approved = approvedFingerprint(tab.tabId, ref)!;
      await assertRiskUnchanged(deps, tab.tabId, ref, described, policy);
      const response = await deps.sendToTab(tab.tabId, { op: "click", ref, expected: approved });
      clearApproved(tab.tabId, ref);
      if (!response.ok) throw new ToolCallError("click-failed", response.error);
      return { meta: gateResult.meta, result: { clicked: ref, label: described.entry.label } };
    }
    case "type": {
      checkRate(deps, tool, policy);
      const tab = defaultTab(tabs, args.tab as number | undefined);
      const ref = requireString(args, "ref");
      const text = requireString(args, "text");
      const submit = args.submit === true;
      const described = await describeRef(deps, tab.tabId, ref, policy);
      await applyLlmEscalation(deps, tab.origin, described);
      // A newline in typed text presses Enter, and Space/Enter on a focused
      // control activates it, so the risk is the max of the field's own risk,
      // the submit risk and what the typed text would do.
      let risk: RiskClass = described.entry.risk;
      if (submit) risk = maxRisk(risk, "commit");
      risk = maxRisk(risk, classifyTypedText(text, described.signals, policy.patterns).risk);
      const gateResult = await gate(
        deps,
        tab.origin,
        risk,
        `type into ${ref}`,
        described.entry.label,
        reason,
        undefined,
        approvalContextFor(tab.origin, described),
      );
      if ("error" in gateResult) throw new ToolCallError(gateResult.error.code, gateResult.error.message);
      recordApproved(tab.tabId, ref, described.fingerprint);
      const approved = approvedFingerprint(tab.tabId, ref)!;
      await assertRiskUnchanged(deps, tab.tabId, ref, described, policy, risk);
      const response = await deps.sendToTab(tab.tabId, { op: "type", ref, text, submit, expected: approved });
      clearApproved(tab.tabId, ref);
      if (!response.ok) throw new ToolCallError("type-failed", response.error);
      const mask = fieldMaskLabel({
        inputType: described.signals.inputType,
        autocomplete: described.signals.autocomplete,
        name: described.entry.name,
        id: described.entry.label,
      });
      const redacted = redactText(text, masking);
      // Never echo typed text when it may be a credential, even if the field
      // itself is not identifiable: masked fields, secret-looking values, and
      // sensitive-sounding field labels all suppress the echo.
      const looksSensitive = redacted !== text || /(pass|secret|token|key|card|cvv|cvc|ssn|pin|iban)/i.test(described.entry.label);
      return {
        meta: gateResult.meta,
        result: { typed: mask ? `[masked:${mask}]` : looksSensitive ? "[masked:possible-secret]" : redacted, ref, label: described.entry.label },
      };
    }
    case "press_key": {
      checkRate(deps, tool, policy);
      const tab = defaultTab(tabs, args.tab as number | undefined);
      const key = requireString(args, "key");
      // Classify against the focused element so Enter inside a form counts as
      // a submit, not just a keystroke.
      const focused = await deps.sendToTab(tab.tabId, { op: "describe_focused", patterns: policy.patterns });
      if (!focused.ok || focused.op !== "focused") {
        throw new ToolCallError("focus-unavailable", !focused.ok ? focused.error : "unexpected response");
      }
      const risk: RiskClass = classifyKey(key, focused.signals).risk;
      const gateResult = await gate(deps, tab.origin, risk, `press ${key}`, focused.label, reason);
      if ("error" in gateResult) throw new ToolCallError(gateResult.error.code, gateResult.error.message);
      // The focused element may change while approval is pending; record its
      // fingerprint and require the content script to match it at press time.
      recordApproved(tab.tabId, "focused", focused.fingerprint);
      const approved = approvedFingerprint(tab.tabId, "focused")!;
      const response = await deps.sendToTab(tab.tabId, { op: "press_key", key, expected: approved });
      clearApproved(tab.tabId, "focused");
      if (!response.ok) throw new ToolCallError("key-failed", response.error);
      return { meta: gateResult.meta, result: { key } };
    }
    case "scroll": {
      checkRate(deps, tool, policy);
      const tab = defaultTab(tabs, args.tab as number | undefined);
      const deltaY = typeof args.deltaY === "number" ? args.deltaY : 600;
      const gateResult = await gate(deps, tab.origin, "interact", "scroll", "page", reason);
      if ("error" in gateResult) throw new ToolCallError(gateResult.error.code, gateResult.error.message);
      const response = await deps.sendToTab(tab.tabId, { op: "scroll", deltaY });
      if (!response.ok) throw new ToolCallError("scroll-failed", response.error);
      return { meta: gateResult.meta, result: { scrolled: deltaY } };
    }
    case "wait_for": {
      checkRate(deps, tool, policy);
      const tab = defaultTab(tabs, args.tab as number | undefined);
      const ref = typeof args.ref === "string" ? args.ref : undefined;
      const text = typeof args.text === "string" ? args.text : undefined;
      if (!ref && !text) throw new ToolCallError("invalid-args", "wait_for needs ref or text.");
      const timeoutMs = typeof args.timeoutMs === "number" ? args.timeoutMs : 10_000;
      const response = await deps.sendToTab(tab.tabId, { op: "wait_for", ref, text, timeoutMs });
      if (!response.ok) throw new ToolCallError("wait-failed", response.error);
      return {
        meta: { origin: tab.origin, risk: "read", decision: "allow", approver: "policy" },
        result: { detail: response.op === "action" ? response.detail : "appeared" },
      };
    }
    default:
      throw new ToolCallError("unknown-tool", `Unknown tool ${tool}.`);
  }
}
