import type { ElementSignals, FormSignals, RefTableData, SnapshotNode } from "@chaperone/shared";

const SNAPSHOT_LIMIT = 900;

let refSeq = 0;

// Refs live in this map only. Keeping them out of the page's DOM means a page
// cannot forge, move or read them, and a new snapshot invalidates old refs.
const refElements = new Map<string, HTMLElement>();

// Stable per-node identity: a page that swaps in a lookalike element gets a
// different id, so a stale approval can never land on the replacement.
const nodeIds = new WeakMap<Element, number>();
let nodeSeq = 0;

export function nodeIdFor(element: Element): number {
  let id = nodeIds.get(element);
  if (id === undefined) {
    nodeSeq += 1;
    id = nodeSeq;
    nodeIds.set(element, id);
  }
  return id;
}

function buildRef(): string {
  refSeq += 1;
  return `e${refSeq}`;
}

function isVisible(element: Element): boolean {
  if (element.closest("[hidden]")) return false;
  const style = getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
  if (element.getAttribute("aria-hidden") === "true") return false;
  if (style.opacity === "0") return false;
  // Zero-size rects can mean "no layout engine" (tests, hidden iframes), not
  // "invisible", so rects are only consulted when the element actually has one.
  return true;
}

function isSensitiveInput(input: HTMLInputElement): boolean {
  const type = input.type.toLowerCase();
  if (type === "password") return true;
  const autocomplete = (input.autocomplete ?? "").toLowerCase();
  if (autocomplete.startsWith("cc-") || autocomplete === "current-password" || autocomplete === "new-password") return true;
  const descriptor = `${input.name} ${input.id} ${input.placeholder}`.toLowerCase();
  return /(pass(word|wd)?|secret|token|api[-_]?key|cvv|cvc|ssn|credit[-_]?card|card[-_]?number)/.test(descriptor);
}

function formSignals(element: Element): FormSignals | undefined {
  const form = element.closest("form");
  if (!form) {
    return element instanceof HTMLInputElement && element.form ? formSignalsOf(element.form) : undefined;
  }
  return formSignalsOf(form);
}

function formSignalsOf(form: HTMLFormElement): FormSignals {
  const inputs = Array.from(form.querySelectorAll("input, textarea, select"));
  const hasSensitiveInputs = inputs.some(
    (input) =>
      input instanceof HTMLInputElement &&
      (isSensitiveInput(input) || input.type === "password"),
  );
  const isSearch =
    (form.getAttribute("role") ?? "") === "search" ||
    form.querySelector('input[type="search"]') !== null ||
    /search/i.test(form.getAttribute("action") ?? "");
  const label =
    form.getAttribute("aria-label") ??
    (form.id ? document.querySelector(`label[for="${CSS.escape(form.id)}"]`)?.textContent : undefined) ??
    undefined;
  return {
    action: form.getAttribute("action") ?? form.action ?? undefined,
    method: (form.getAttribute("method") ?? "get").toLowerCase(),
    label: label?.trim() || undefined,
    hasSensitiveInputs,
    isSearch,
  };
}

function directChild(element: Element, tagName: string): Element | undefined {
  for (const child of Array.from(element.children)) {
    if (child.tagName.toLowerCase() === tagName) return child;
  }
  return undefined;
}

function sectionLabelFor(element: Element): string | undefined {
  let current: Element | null = element.parentElement;
  let headingFallback: string | undefined;
  while (current && current !== document.body) {
    const tag = current.tagName.toLowerCase();
    if (tag === "fieldset") {
      const legend = directChild(current, "legend");
      const text = (legend?.textContent ?? "").trim();
      if (text) return text.slice(0, 120);
    }
    const role = (current.getAttribute("role") ?? "").toLowerCase();
    let labelled = current.getAttribute("aria-label")?.trim() ?? "";
    if (!labelled) {
      const ids = current.getAttribute("aria-labelledby")?.trim();
      if (ids) {
        labelled = ids
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
          .filter(Boolean)
          .join(" ")
          .trim();
      }
    }
    const labelledContainer =
      tag === "section" ||
      tag === "form" ||
      tag === "dialog" ||
      tag === "fieldset" ||
      role === "region" ||
      role === "group" ||
      role === "dialog" ||
      role === "form";
    if (labelled && labelledContainer) return labelled.slice(0, 120);
    if (!headingFallback) {
      for (const headingTag of ["h1", "h2", "h3", "h4", "h5", "h6"]) {
        const heading = directChild(current, headingTag);
        const text = (heading?.textContent ?? "").trim();
        if (text) {
          headingFallback = text.slice(0, 120);
          break;
        }
      }
    }
    current = current.parentElement;
  }
  return headingFallback;
}

export function elementSignals(element: Element, accessibleName?: string): ElementSignals {
  const tagName = element.tagName.toLowerCase();
  const role = (element.getAttribute("role") ?? implicitRole(element)) || "generic";
  const signals: ElementSignals = { tagName, role, accessibleName };
  const sectionLabel = sectionLabelFor(element);
  if (sectionLabel) signals.sectionLabel = sectionLabel;
  if (element instanceof HTMLInputElement) {
    signals.inputType = element.type;
    signals.autocomplete = element.autocomplete || undefined;
    signals.disabled = element.disabled;
  }
  if (element instanceof HTMLButtonElement) {
    signals.inputType = element.type;
    signals.disabled = element.disabled;
  }
  if (element instanceof HTMLAnchorElement || element instanceof HTMLAreaElement) {
    signals.href = element.href || undefined;
  }
  signals.isContentEditable = element instanceof HTMLElement && element.isContentEditable;
  const form = formSignals(element);
  if (form) signals.form = form;
  return signals;
}

export function implicitRole(element: Element): string {
  const tag = element.tagName.toLowerCase();
  switch (tag) {
    case "a":
      return (element as HTMLAnchorElement).href ? "link" : "generic";
    case "button":
      return "button";
    case "input": {
      const type = (element as HTMLInputElement).type.toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "submit" || type === "button" || type === "image" || type === "reset") return "button";
      if (type === "range") return "slider";
      if (type === "number") return "spinbutton";
      return "textbox";
    }
    case "textarea":
      return "textbox";
    case "select":
      return "combobox";
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return "heading";
    case "img":
      return "img";
    case "nav":
      return "navigation";
    case "main":
      return "main";
    case "ul":
    case "ol":
      return "list";
    case "li":
      return "listitem";
    case "table":
      return "table";
    case "dialog":
      return "dialog";
    case "summary":
      return "summary";
    case "details":
      return "group";
    default:
      return "generic";
  }
}

const IGNORED_TAGS = new Set(["script", "style", "noscript", "template", "link", "meta", "head", "svg", "path"]);

export interface SnapshotOutput {
  text: string;
  refTable: Omit<RefTableData, "seq" | "url" | "origin">;
  truncated: boolean;
}

interface SnapshotOptions {
  maskField: (input: HTMLInputElement) => string | undefined;
  maskText: (text: string) => string;
  getAccessibleName: (element: Element) => string;
  maxChars: number;
}

export function buildSnapshot(options: SnapshotOptions): SnapshotOutput {
  refElements.clear();
  const entries: RefTableData["entries"] = {};
  const lines: string[] = [];
  let count = 0;
  let truncated = false;

  const walk = (element: Element, depth: number): void => {
    if (truncated) return;
    if (count >= SNAPSHOT_LIMIT) {
      truncated = true;
      return;
    }
    if (IGNORED_TAGS.has(element.tagName.toLowerCase())) return;
    if (element.tagName.toLowerCase() === "iframe") {
      // Frame contents are a separate document the content script cannot see.
      // Say so explicitly instead of listing the frame as an empty generic.
      const label =
        (element.getAttribute("aria-label") ?? element.getAttribute("title") ?? "").trim().slice(0, 120) || "untitled";
      lines.push(`${"  ".repeat(depth)}- iframe "${options.maskText(label)}" (contents not visible to Chaperone)`);
      count += 1;
      return;
    }
    if (!isVisible(element)) {
      const text = (element.textContent ?? "").trim();
      if (text.length > 0 && element.children.length === 0) {
        lines.push(`${"  ".repeat(depth)}- [hidden] ${options.maskText(text).slice(0, 80)}`);
      }
      return;
    }

    const role = element.getAttribute("role") ?? implicitRole(element);
    const name = options.getAccessibleName(element).trim();
    const text = element.children.length === 0 ? (element.textContent ?? "").trim() : "";
    const isInteractive =
      element.matches("a[href], button, input, select, textarea, summary, [role], [tabindex], [contenteditable=true]") ||
      element.matches('[onclick], label[for]');

    const parts: string[] = [`- ${role}`];
    if (name) parts.push(`"${options.maskText(name).slice(0, 120)}"`);

    let value: string | undefined;
    if (element instanceof HTMLInputElement) {
      if (element.type === "checkbox" || element.type === "radio") {
        parts.push(element.checked ? "(checked)" : "(unchecked)");
      } else if (element.type !== "password" && element.type !== "hidden") {
        const mask = options.maskField(element);
        if (mask) value = `[masked:${mask}]`;
        else if (element.value) value = `"${options.maskText(element.value).slice(0, 80)}"`;
      } else if (element.type === "password") {
        value = "[masked:password]";
      }
    } else if (element instanceof HTMLTextAreaElement) {
      if (element.value) value = `"${options.maskText(element.value).slice(0, 80)}"`;
    } else if (element instanceof HTMLSelectElement) {
      value = `"${options.maskText(element.options[element.selectedIndex]?.text ?? "")}"`;
    }
    if (value) parts.push(`value=${value}`);
    if (element instanceof HTMLInputElement && element.disabled) parts.push("(disabled)");
    if (text && !name && !isInteractive) {
      const masked = options.maskText(text).replace(/\s+/g, " ").slice(0, 160);
      if (masked) parts.push(masked);
    }

    if (isInteractive && !(element instanceof HTMLInputElement && element.type === "hidden")) {
      const ref = buildRef();
      refElements.set(ref, element as HTMLElement);
      const label = name || text || role;
      entries[ref] = {
        ref,
        role,
        name,
        label: label.slice(0, 120),
        risk: "read",
        signals: elementSignals(element, name),
      };
      parts.push(`[${ref}]`);
    }

    const line = `${"  ".repeat(depth)}${parts.join(" ")}`;
    if (line.trim() !== `- ${role}` || depth > 0) lines.push(line);
    count += 1;
    // Open shadow roots hold real UI; walk them inline so their controls get
    // refs and policy coverage instead of silently disappearing.
    if (element.shadowRoot) {
      for (const child of Array.from(element.shadowRoot.children)) walk(child, depth + 1);
    }
    for (const child of Array.from(element.children)) walk(child, depth + 1);
  };

  if (document.body) {
    for (const child of Array.from(document.body.children)) walk(child, 0);
  }

  let text = lines.join("\n");
  if (text.length > options.maxChars) {
    text = `${text.slice(0, options.maxChars)}\n…[snapshot truncated at ${options.maxChars} characters]`;
    truncated = true;
  }
  return { text, refTable: { entries }, truncated };
}

export function resolveRef(ref: string): HTMLElement | undefined {
  const element = refElements.get(ref);
  if (element && element.isConnected) return element;
  return undefined;
}

export interface RefFingerprint {
  ref: string;
  nodeId: number;
  tag: string;
  role: string;
  name: string;
  visibleText: string;
  formAction: string;
}

export function fingerprintElement(element: HTMLElement, ref: string): RefFingerprint {
  const form = element.closest("form");
  return {
    ref,
    nodeId: nodeIdFor(element),
    tag: element.tagName.toLowerCase(),
    role: element.getAttribute("role") ?? "",
    name: (element.getAttribute("aria-label") ?? "").trim(),
    visibleText: (element.textContent ?? "").trim().slice(0, 200),
    formAction: form?.getAttribute("action") ?? "",
  };
}

export function fingerprintRef(ref: string): RefFingerprint | undefined {
  const element = resolveRef(ref);
  if (!element) return undefined;
  return fingerprintElement(element, ref);
}

export function scrollIntoViewSafe(element: Element): void {
  try {
    element.scrollIntoView({ block: "center", inline: "center" });
  } catch {
    // Detached nodes throw; the click will report the real error.
  }
}

/**
 * Returns the element that would receive a real click at the target's
 * location, or undefined when hit-testing is unavailable (no layout).
 */
export type HitTester = (x: number, y: number) => Element | null;

export function coveringElement(element: HTMLElement, hitTest?: HitTester): Element | undefined {
  const tester = hitTest ?? (typeof document.elementFromPoint === "function" ? (x, y) => document.elementFromPoint(x, y) : undefined);
  if (!tester) return undefined;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return undefined;
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const hit = tester(x, y);
  if (!hit) return undefined;
  if (hit === element || element.contains(hit) || hit.contains(element)) return undefined;
  return hit;
}

export function clickElement(element: HTMLElement, hitTest?: HitTester): void {
  scrollIntoViewSafe(element);
  // An overlay on top means the user would click the overlay, not this
  // element. Refuse rather than act on something the user cannot see.
  const covering = coveringElement(element, hitTest);
  if (covering) {
    throw new Error(
      `target is covered by <${covering.tagName.toLowerCase()}>; refusing to click something the user cannot see`,
    );
  }
  element.focus?.({ preventScroll: true });
  element.click();
}

export function typeInto(element: HTMLElement, text: string, submit: boolean): void {
  element.focus();
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    const next = element instanceof HTMLInputElement && element.type === "number" ? text : element.value + text;
    setter?.call(element, next);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  } else if (element.isContentEditable) {
    element.textContent = (element.textContent ?? "") + text;
    element.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
  } else {
    throw new Error("target is not an editable field");
  }
  if (submit) pressKey("Enter");
}

export function pressKey(key: string): void {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  const eventInit: KeyboardEventInit = { key, bubbles: true, cancelable: true };
  target.dispatchEvent(new KeyboardEvent("keydown", eventInit));
  target.dispatchEvent(new KeyboardEvent("keypress", eventInit));
  target.dispatchEvent(new KeyboardEvent("keyup", eventInit));
  if (key === "Enter" && target instanceof HTMLInputElement && target.form) {
    target.form.requestSubmit();
  }
}

export function scrollPage(deltaY: number): void {
  window.scrollBy({ top: deltaY, behavior: "instant" as ScrollBehavior });
}

export async function waitFor(predicate: () => Element | undefined, timeoutMs: number): Promise<Element> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = predicate();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for element`);
}

export function findText(text: string): Element | undefined {
  const needle = text.toLowerCase();
  const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if ((node.textContent ?? "").toLowerCase().includes(needle) && isVisible(node.parentElement ?? document.body)) {
      return node.parentElement ?? undefined;
    }
  }
  return undefined;
}

export function toSnapshotNode(role: string, name: string): SnapshotNode {
  return { role, name };
}
