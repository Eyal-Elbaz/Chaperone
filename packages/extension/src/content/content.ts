import { computeAccessibleName } from "dom-accessibility-api";
import {
  DEFAULT_PATTERNS,
  classifyElement,
  fieldMaskLabel,
  matchesAnyPattern,
  redactText,
  type ElementSignals,
  type MaskingOptions,
  type PatternLists,
  type RefEntry,
} from "@chaperone/shared";
import {
  buildSnapshot,
  clickElement,
  elementSignals,
  findText,
  fingerprintRef,
  pressKey,
  resolveRef,
  scrollPage,
  typeInto,
  waitFor,
} from "./dom";

export const CONTENT_READY = "chaperone:content-ready";

export type ContentRequest =
  | { op: "ping" }
  | { op: "snapshot"; masking: MaskingOptions; maxChars: number; patterns: PatternLists }
  | { op: "describe"; ref: string; patterns: PatternLists }
  | { op: "click"; ref: string; expected?: { tag: string; role: string; label: string } }
  | { op: "type"; ref: string; text: string; submit?: boolean; expected?: { tag: string; role: string; label: string } }
  | { op: "press_key"; key: string }
  | { op: "scroll"; deltaY: number }
  | { op: "wait_for"; ref?: string; text?: string; timeoutMs: number };

export type ContentResponse =
  | {
      ok: true;
      op: "snapshot";
      text: string;
      entries: Record<string, RefEntry>;
      findings: string[];
      truncated: boolean;
    }
  | { ok: true; op: "describe"; signals: ElementSignals; entry: RefEntry; fingerprint: { tag: string; role: string; label: string } }
  | { ok: true; op: "action"; detail: string }
  | { ok: true; op: "ping"; href: string }
  | { ok: false; error: string };

function maskField(input: HTMLInputElement): string | undefined {
  return fieldMaskLabel({
    inputType: input.type,
    autocomplete: input.autocomplete,
    name: input.name,
    id: input.id,
    placeholder: input.placeholder,
    tagName: input.tagName.toLowerCase(),
  });
}

function describeRef(
  ref: string,
  patterns: PatternLists,
): { element: HTMLElement; entry: RefEntry; signals: ElementSignals } {
  const element = resolveRef(ref);
  if (!element) throw new Error(`unknown ref ${ref}; take a fresh snapshot`);
  const name = computeAccessibleName(element).trim();
  const signals = elementSignals(element, name);
  const assessment = classifyElement({ signals, patterns, currentOrigin: location.origin });
  const entry: RefEntry = {
    ref,
    role: signals.role,
    name,
    label: (name || element.textContent?.trim() || signals.role).slice(0, 120),
    risk: assessment.risk,
    signals,
  };
  return { element, entry, signals };
}

function hiddenTextFindings(patterns: PatternLists): string[] {
  const findings: string[] = [];
  const all = document.querySelectorAll<HTMLElement>("body *");
  let checked = 0;
  for (const element of all) {
    if (checked++ > 3000) break;
    if (element.children.length > 0) continue;
    const text = (element.textContent ?? "").trim();
    if (text.length < 8) continue;
    const visible = element.getBoundingClientRect().width > 0 || element.getBoundingClientRect().height > 0;
    if (!visible) {
      const injection = matchesAnyPattern(text, patterns.injection);
      if (injection) {
        findings.push(`hidden text with instruction-like phrase "${injection}": "${text.slice(0, 100)}"`);
      }
    }
  }
  return findings;
}

function assertExpected(ref: string, expected?: { tag: string; role: string; label: string }): void {
  if (!expected) return;
  const current = fingerprintRef(ref);
  if (!current) throw new Error(`ref ${ref} no longer resolves`);
  if (current.tag !== expected.tag || current.role !== expected.role || current.label !== expected.label) {
    throw new Error(
      `target changed since approval (${expected.tag} "${expected.label}" -> ${current.tag} "${current.label}")`,
    );
  }
}

export function handleRequest(request: ContentRequest): ContentResponse {
  try {
    switch (request.op) {
      case "ping":
        return { ok: true, op: "ping", href: location.href };
      case "snapshot": {
        const snapshot = buildSnapshot({
          maskField,
          maskText: (text) => redactText(text, request.masking),
          getAccessibleName: (element) => computeAccessibleName(element),
          maxChars: request.maxChars,
        });
        const entries = snapshot.refTable.entries;
        for (const entry of Object.values(entries)) {
          entry.risk = classifyElement({
            signals: entry.signals,
            patterns: request.patterns,
            currentOrigin: location.origin,
          }).risk;
        }
        const findings = hiddenTextFindings(request.patterns);
        for (const line of snapshot.text.split("\n")) {
          const injection = matchesAnyPattern(line, request.patterns.injection);
          if (injection && !line.startsWith("- [hidden]")) {
            findings.push(`visible text with instruction-like phrase "${injection}": "${line.trim().slice(0, 100)}"`);
          }
        }
        return { ok: true, op: "snapshot", text: snapshot.text, entries, findings, truncated: snapshot.truncated };
      }
      case "describe": {
        const { entry, signals } = describeRef(request.ref, request.patterns);
        const fingerprint = fingerprintRef(request.ref);
        return {
          ok: true,
          op: "describe",
          signals,
          entry,
          fingerprint: { tag: fingerprint?.tag ?? "", role: fingerprint?.role ?? "", label: fingerprint?.label ?? "" },
        };
      }
      case "click": {
        assertExpected(request.ref, request.expected);
        const { element } = describeRef(request.ref, DEFAULT_PATTERNS);
        clickElement(element);
        return { ok: true, op: "action", detail: `clicked ${request.ref}` };
      }
      case "type": {
        assertExpected(request.ref, request.expected);
        const { element } = describeRef(request.ref, DEFAULT_PATTERNS);
        typeInto(element, request.text, request.submit ?? false);
        return { ok: true, op: "action", detail: `typed into ${request.ref}` };
      }
      case "press_key": {
        pressKey(request.key);
        return { ok: true, op: "action", detail: `pressed ${request.key}` };
      }
      case "scroll": {
        scrollPage(request.deltaY);
        return { ok: true, op: "action", detail: `scrolled ${request.deltaY}px` };
      }
      case "wait_for":
        return { ok: false, error: "wait_for must be dispatched asynchronously" };
      default:
        return { ok: false, error: "unsupported operation" };
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function handleRequestAsync(request: ContentRequest): Promise<ContentResponse> {
  if (request.op === "wait_for") {
    try {
      const element = await waitFor(
        () => (request.ref ? resolveRef(request.ref) : request.text ? findText(request.text) : undefined),
        request.timeoutMs,
      );
      return { ok: true, op: "action", detail: `element <${element.tagName.toLowerCase()}> appeared` };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  return handleRequest(request);
}

export function installContentListener(): void {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object" || !("op" in message)) return false;
    void handleRequestAsync(message as ContentRequest).then(sendResponse);
    return true;
  });
}
