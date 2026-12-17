import { DEFAULT_PATTERNS, matchPatternAnyForm } from "./patterns";
import type { ElementSignals, PatternLists, RiskAssessment, RiskClass } from "./types";

export interface ClassifyInput {
  signals: ElementSignals;
  patterns: PatternLists;
  currentOrigin?: string;
}

const SUBMIT_TYPES = new Set(["submit", "image", "button", "reset"]);
const FIELD_TYPES = new Set([
  "text",
  "email",
  "url",
  "tel",
  "number",
  "date",
  "datetime-local",
  "month",
  "week",
  "time",
  "password",
  "search",
  "range",
  "color",
]);

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
  "slider",
  "spinbutton",
  "combobox",
  "option",
  "summary",
  "checkbox",
  "radio",
  "treeitem",
]);

const READ_ROLES = new Set([
  "heading",
  "paragraph",
  "text",
  "staticText",
  "img",
  "image",
  "listitem",
  "list",
  "table",
  "row",
  "cell",
  "columnheader",
  "rowheader",
  "article",
  "region",
  "banner",
  "navigation",
  "main",
  "contentinfo",
  "separator",
  "caption",
  "code",
  "blockquote",
]);

function isEditableField(signals: ElementSignals): boolean {
  const tag = signals.tagName.toLowerCase();
  if (tag === "textarea") return true;
  if (signals.isContentEditable) return true;
  if (tag === "input") {
    const type = (signals.inputType ?? "text").toLowerCase();
    return FIELD_TYPES.has(type) || type === "file";
  }
  return false;
}

// Commit-class label patterns only mean something for controls that can
// actually submit or trigger an action. A heading or paragraph that happens
// to say "delete account" is still read-only content.
function isCommitCapable(signals: ElementSignals): boolean {
  const tag = signals.tagName.toLowerCase();
  const role = (signals.role || "").toLowerCase();
  if (isSubmitControl(signals)) return true;
  if (tag === "button" || tag === "a" || role === "link" || role === "button") return true;
  if (role === "menuitem" || role === "menuitemcheckbox" || role === "menuitemradio" || role === "tab" || role === "option") {
    return true;
  }
  if (tag === "input" && SUBMIT_TYPES.has((signals.inputType ?? "").toLowerCase())) return true;
  return false;
}

function isFormField(signals: ElementSignals): boolean {
  const tag = signals.tagName.toLowerCase();
  if (tag === "textarea" || tag === "select") return true;
  if (signals.isContentEditable) return true;
  if (tag === "input") {
    const type = (signals.inputType ?? "text").toLowerCase();
    return FIELD_TYPES.has(type) || type === "file";
  }
  return false;
}

function isToggleField(signals: ElementSignals): boolean {
  if (signals.tagName.toLowerCase() !== "input") return false;
  const type = (signals.inputType ?? "").toLowerCase();
  return type === "checkbox" || type === "radio";
}

function isSubmitControl(signals: ElementSignals): boolean {
  const tag = signals.tagName.toLowerCase();
  if (tag === "input") return SUBMIT_TYPES.has((signals.inputType ?? "").toLowerCase());
  if (tag === "button") {
    const type = (signals.inputType ?? "").toLowerCase();
    if (type === "button" || type === "reset") return false;
    // Buttons default to type="submit" inside a form; without a form context
    // an unspecified type is treated as a plain button.
    return type === "submit" || (type === "" && signals.form !== undefined);
  }
  return false;
}

function crossOriginHref(href: string, currentOrigin?: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (!currentOrigin) return undefined;
  return parsed.origin !== currentOrigin ? parsed.origin : undefined;
}

export function classifyElement({ signals, patterns, currentOrigin }: ClassifyInput): RiskAssessment {
  const reasons: string[] = [];
  const name = signals.accessibleName ?? signals.form?.label ?? "";
  const tag = signals.tagName.toLowerCase();
  const role = (signals.role || "").toLowerCase();

  const commitCapable = isCommitCapable(signals);
  const labelCommit = commitCapable ? matchPatternAnyForm(name, patterns.commit) : undefined;
  const sectionCommit = commitCapable ? matchPatternAnyForm(signals.sectionLabel, patterns.commit) : undefined;
  const commitPattern = labelCommit ?? sectionCommit;
  if (labelCommit) {
    reasons.push(`target label matches commit pattern "${labelCommit}"`);
  } else if (sectionCommit) {
    reasons.push(`surrounding section "${signals.sectionLabel}" matches commit pattern "${sectionCommit}"`);
  }

  const hrefOrigin = signals.href ? crossOriginHref(signals.href, currentOrigin) : undefined;

  if (isSubmitControl(signals)) {
    if (commitPattern) {
      reasons.push("submit control with a commit-like label");
      return { risk: "commit", reasons };
    }
    if (signals.form?.hasSensitiveInputs) {
      reasons.push("submit control inside a form with sensitive inputs");
      return { risk: "commit", reasons };
    }
    if (signals.form?.isSearch) {
      reasons.push("submit control inside a search form");
      return { risk: "write", reasons };
    }
    reasons.push(signals.form ? "submit control inside a form" : "submit control without a detected form");
    return { risk: "commit", reasons };
  }

  if (commitPattern) {
    return { risk: "commit", reasons };
  }

  if (hrefOrigin) {
    reasons.push(`link navigates to a different origin (${hrefOrigin})`);
    return { risk: "navigation", reasons };
  }

  if (isToggleField(signals)) {
    if (signals.form?.hasSensitiveInputs) {
      reasons.push("toggle inside a form with sensitive inputs");
      return { risk: "commit", reasons };
    }
    reasons.push("toggle control");
    return { risk: "interact", reasons };
  }

  if (isFormField(signals)) {
    const type = (signals.inputType ?? "").toLowerCase();
    if (type === "password") reasons.push("password field");
    else if (type === "file") reasons.push("file input");
    else reasons.push("editable field");
    const writePattern = matchPatternAnyForm(name, patterns.write);
    if (writePattern) reasons.push(`target label matches write pattern "${writePattern}"`);
    return { risk: "write", reasons };
  }

  if (role === "checkbox" || role === "radio" || role === "switch") {
    reasons.push(`interactive control (role ${role})`);
    return { risk: "interact", reasons };
  }

  if (INTERACTIVE_ROLES.has(role) || tag === "a" || tag === "button" || tag === "summary") {
    const interactPattern = matchPatternAnyForm(name, patterns.interact);
    if (interactPattern) reasons.push(`target label matches interact pattern "${interactPattern}"`);
    reasons.push(`interactive control (${role || tag})`);
    return { risk: "interact", reasons };
  }

  if (READ_ROLES.has(role)) {
    reasons.push(`read-only content (${role})`);
    return { risk: "read", reasons };
  }

  reasons.push(`no interactive behavior detected (${role || tag})`);
  return { risk: "read", reasons };
}

const RISK_ORDER: Record<RiskClass, number> = {
  read: 0,
  interact: 1,
  write: 2,
  navigation: 3,
  commit: 4,
};

export function maxRisk(a: RiskClass, b: RiskClass): RiskClass {
  return RISK_ORDER[a] >= RISK_ORDER[b] ? a : b;
}

const MODIFIER = /(ctrl|control|meta|cmd|command|alt|option)\s*\+/i;

const ACTIVATABLE_ROLES = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "summary",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "option",
  "treeitem",
]);

/**
 * Space and Enter activate a focused control exactly like a click, so they are
 * classified as a click on that element and inherit its commit rules.
 */
function activationContext(context?: ElementSignals): boolean {
  if (!context) return false;
  const tag = context.tagName.toLowerCase();
  const role = (context.role || "").toLowerCase();
  return (
    tag === "button" ||
    tag === "a" ||
    tag === "summary" ||
    ACTIVATABLE_ROLES.has(role) ||
    (tag === "input" && ["checkbox", "radio", "button", "submit", "image", "reset"].includes((context.inputType ?? "").toLowerCase()))
  );
}

export function classifyKey(
  key: string,
  context?: ElementSignals,
  patterns: PatternLists = DEFAULT_PATTERNS,
): RiskAssessment {
  const normalized = key.toLowerCase();
  // Browsers act on a key press by what the last token says ("Control+Enter"
  // is an Enter press) while the modifier changes what it does (new tab,
  // download, save, ...). Both are treated as commit-class.
  if (MODIFIER.test(key)) {
    return { risk: "commit", reasons: [`modifier key combination ${key}`] };
  }
  const isActivation = normalized === "enter" || normalized === " " || normalized === "space" || normalized === "spacebar";
  if (isActivation && context?.form) {
    return {
      risk: "commit",
      reasons: ["Enter pressed inside a form may submit it"],
    };
  }
  // Enter in any editable field can submit an implicit form or insert a
  // newline that the page treats as a commit, even without a <form>.
  if (normalized === "enter" && context && isEditableField(context)) {
    return {
      risk: "commit",
      reasons: ["Enter in an editable field may submit or commit"],
    };
  }
  if (isActivation && activationContext(context)) {
    // Same classification as clicking the element itself.
    const asClick = classifyElement({ signals: context!, patterns });
    return { risk: asClick.risk, reasons: [`${key} activates ${context!.role || context!.tagName} (treated as a click)`, ...asClick.reasons] };
  }
  if (normalized === "enter" || normalized === "tab" || normalized === "escape" || normalized === "shift+tab") {
    return { risk: "interact", reasons: [`navigation key ${key}`] };
  }
  if (normalized === " " || normalized === "space" || normalized === "spacebar") {
    return { risk: "interact", reasons: ["space scrolls the page"] };
  }
  if (normalized.startsWith("arrow") || normalized === "pageup" || normalized === "pagedown" || normalized === "home" || normalized === "end") {
    return { risk: "interact", reasons: [`scrolling key ${key}`] };
  }
  return { risk: "write", reasons: [`typing key ${key}`] };
}

/**
 * Typed text that contains a newline presses Enter as far as the page is
 * concerned, so it carries Enter's risk in addition to being a write.
 */
export function classifyTypedText(
  text: string,
  context?: ElementSignals,
  patterns?: PatternLists,
): RiskAssessment {
  if (!/[\r\n]/.test(text)) {
    return { risk: "write", reasons: ["typing text"] };
  }
  const enter = classifyKey("Enter", context, patterns);
  return {
    risk: maxRisk("write", enter.risk),
    reasons: ["typed text contains a newline (acts as Enter)", ...enter.reasons],
  };
}

export interface NavigationInput {
  crossOrigin: boolean;
  knownLink: boolean;
}

export function classifyNavigation({ crossOrigin, knownLink }: NavigationInput): RiskAssessment {
  if (crossOrigin) {
    return { risk: "navigation", reasons: ["navigation to a different origin"] };
  }
  if (!knownLink) {
    return { risk: "navigation", reasons: ["agent-typed URL that was not a link in the last snapshot"] };
  }
  return { risk: "interact", reasons: ["same-origin navigation to a known link"] };
}
