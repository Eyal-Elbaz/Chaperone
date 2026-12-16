import type { AttachedTab } from "./tabs";

export type OriginChangeAction =
  | { kind: "keep"; url: string }
  | { kind: "repoint"; url: string; origin: string }
  | { kind: "detach"; reason: string };

/**
 * Decides what an attached tab's URL change means. Redirects, meta refresh,
 * location changes and history navigation all surface here as a URL change,
 * so one rule covers all four mechanisms.
 *
 * The tab's recorded origin must always match where it actually is, or policy
 * would be evaluated against the wrong origin. Moving to another origin is
 * only allowed when the user already attached that origin (a multi-tab
 * workflow); taint is global and is kept either way.
 */
export function decideOriginChange(entry: AttachedTab, newUrl: string, attached: AttachedTab[]): OriginChangeAction {
  let origin: string | undefined;
  try {
    const parsed = new URL(newUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") origin = parsed.origin;
  } catch {
    origin = undefined;
  }
  if (origin === undefined) {
    return { kind: "detach", reason: "navigated to a non-http(s) page" };
  }
  if (origin === entry.origin) {
    return { kind: "keep", url: newUrl };
  }
  const alreadyAttached = attached.some((tab) => tab.tabId !== entry.tabId && tab.origin === origin);
  if (alreadyAttached) {
    return { kind: "repoint", url: newUrl, origin };
  }
  return { kind: "detach", reason: `left the attached origin for ${origin}` };
}
