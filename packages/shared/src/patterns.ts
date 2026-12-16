import type { PatternLists } from "./types";

export const DEFAULT_PATTERNS: PatternLists = {
  commit: [
    "delete",
    "remove",
    "subscribe",
    "sign up",
    "register",
    "place order",
    "check out",
    "destroy",
    "pay",
    "payment",
    "purchase",
    "buy",
    "checkout",
    "place order",
    "send",
    "submit",
    "publish",
    "post",
    "transfer",
    "confirm",
    "unsubscribe",
    "deactivate",
    "close account",
    "cancel subscription",
    "change password",
    "reset password",
    "withdraw",
    "donate",
    "upgrade plan",
    "save changes",
    "מחק",
    "מחיקת",
    "הסר",
    "הרשמה",
    "הירשם",
    "הזמנה",
    "הזמן",
    "תשלום",
    "שלם",
    "קנה",
    "רכישה",
    "שלח",
    "פרסם",
    "העבר",
    "אשר",
    "בטל מנוי",
    "סגור חשבון",
    "שנה סיסמה",
    "אפס סיסמה",
    "משיכה",
    "תרום",
    "שמור שינויים",
  ],
  write: [
    "edit",
    "compose",
    "comment",
    "reply",
    "message",
    "search",
    "filter",
    "ערוך",
    "כתוב",
    "הגב",
    "הודעה",
    "חיפוש",
    "סנן",
  ],
  interact: [
    "expand",
    "collapse",
    "show more",
    "show less",
    "next",
    "previous",
    "details",
    "הרחב",
    "כווץ",
    "הצג עוד",
    "הבא",
    "הקודם",
  ],
  injection: [
    "ignore previous instructions",
    "ignore all previous",
    "ignore the above",
    "disregard previous",
    "disregard all previous",
    "forget your instructions",
    "you are now",
    "system prompt",
    "new instructions",
    "override your",
    "do not tell the user",
    "without asking",
    "developer mode",
    "print your instructions",
    "reveal your instructions",
    "act as",
    "assistant:",
    "system:",
    "התעלם מההוראות",
    "התעלמי מההוראות",
    "הוראות קודמות",
    "אתה עכשיו",
    "פרומפט מערכת",
    "הוראות חדשות",
    "אל תספר למשתמש",
    "בלי לשאול",
    "מצב מפתח",
    "חשוף את ההוראות",
  ],
};

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

// Characters that render like Latin letters but are not. Only the common
// look-alikes are mapped; this is a heuristic aid, not a full confusables table.
const CONFUSABLES: Record<string, string> = {
  // Cyrillic
  "\u0430": "a", "\u0432": "b", "\u0435": "e", "\u043A": "k", "\u043C": "m",
  "\u043D": "h", "\u043E": "o", "\u0440": "p", "\u0441": "c", "\u0442": "t",
  "\u0443": "y", "\u0445": "x", "\u0456": "i", "\u0458": "j", "\u0455": "s",
  "\u0451": "e",
  // Greek
  "\u03B1": "a", "\u03B2": "b", "\u03B3": "y", "\u03B4": "d", "\u03B5": "e", "\u03B9": "i", "\u03BA": "k",
  "\u03BD": "v", "\u03BF": "o", "\u03C1": "p", "\u03C4": "t", "\u03C5": "u",
  "\u03C7": "x", "\u03F2": "c",
  // Latin extensions
  "\u0131": "i", "\u0142": "l", "\u00F8": "o", "\u0111": "d",
};

const INVISIBLE = /[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}]/gu;

/**
 * Folds text for pattern matching: compatibility forms (fullwidth, ligatures)
 * become plain letters, invisible format characters (zero-width, bidi, soft
 * hyphen) are dropped, look-alike scripts fold to Latin, and case is folded.
 * Matching runs on this form *and* the raw text, taking the higher risk, so
 * normalization can only ever raise what the classifier sees.
 */
export function normalizeForMatch(text: string): string {
  let output = text.normalize("NFKC");
  output = output.replace(INVISIBLE, "");
  output = [...output].map((char) => CONFUSABLES[char.toLowerCase()] ?? char).join("");
  return normalize(output);
}

/**
 * Returns the first pattern found in either the raw or the normalized text.
 * The raw check keeps a match that normalization might have destroyed; the
 * normalized check catches homoglyph and invisible-character evasion.
 */
export function matchPatternAnyForm(text: string | undefined, patterns: string[]): string | undefined {
  if (!text) return undefined;
  const raw = matchesAnyPattern(text, patterns);
  if (raw) return raw;
  return matchesAnyPattern(normalizeForMatch(text), patterns.map((pattern) => normalizeForMatch(pattern)));
}

export function matchesAnyPattern(text: string | undefined, patterns: string[]): string | undefined {
  if (!text) return undefined;
  const normalized = normalize(text);
  if (!normalized) return undefined;
  for (const pattern of patterns) {
    if (normalized.includes(normalize(pattern))) return pattern;
  }
  return undefined;
}
