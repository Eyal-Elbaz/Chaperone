import type { PatternLists } from "./types";

export const DEFAULT_PATTERNS: PatternLists = {
  commit: [
    "delete",
    "delete account",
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
    "send",
    "submit",
    "publish",
    "post",
    "transfer",
    "confirm",
    "authorize",
    "approve",
    "unsubscribe",
    "deactivate",
    "close account",
    "cancel subscription",
    "change password",
    "reset password",
    "change account",
    "account change",
    "account changes",
    "update account",
    "edit account",
    "withdraw",
    "donate",
    "upgrade plan",
    "save changes",
    "מחק",
    "מחיקת",
    "מחיקה",
    "מחיקת חשבון",
    "הסר",
    "הרשמה",
    "הירשם",
    "להירשם",
    "הזמנה",
    "הזמן",
    "תשלום",
    "שלם",
    "לשלם",
    "תשלם",
    "קנה",
    "לקנות",
    "רכישה",
    "שלח",
    "לשלוח",
    "תשלח",
    "פרסם",
    "פרסום",
    "לפרסם",
    "תפרסם",
    "העבר",
    "העברה",
    "להעביר",
    "תעביר",
    "אשר",
    "אישור",
    "לאשר",
    "תאשר",
    "הגש",
    "בטל מנוי",
    "ביטול מנוי",
    "סגור חשבון",
    "סגירת חשבון",
    "שנה סיסמה",
    "שנה חשבון",
    "שינוי חשבון",
    "שינויי חשבון",
    "עדכון חשבון",
    "אפס סיסמה",
    "משיכה",
    "למשוך",
    "תרום",
    "לתרום",
    "שמור שינויים",
    "למחוק",
    "תמחק",
    "לבטל",
    "לשנות",
    "לאפס",
    "לסגור",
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

const HEBREW_MARKS = /[\u0591-\u05C7]/gu;
const HEBREW_FINAL_FORMS: Record<string, string> = {
  "\u05DA": "\u05DB", // final kaf -> kaf
  "\u05DD": "\u05DE", // final mem -> mem
  "\u05DF": "\u05E0", // final nun -> nun
  "\u05E3": "\u05E4", // final pe -> pe
  "\u05E5": "\u05E6", // final tsadi -> tsadi
};

/**
 * Hebrew letter normalization: strips niqqud/cantillation marks and folds the
 * five final letter forms to their regular forms, so patterns match text
 * regardless of vocalization or word-final spelling.
 */
export function normalizeHebrew(text: string): string {
  return text
    .replace(HEBREW_MARKS, "")
    .replace(/[\u05DA\u05DD\u05DF\u05E3\u05E5]/g, (char) => HEBREW_FINAL_FORMS[char] ?? char);
}

function normalize(text: string): string {
  return normalizeHebrew(text.toLowerCase().replace(/\s+/g, " ").trim());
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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function patternRegex(normalizedPattern: string): RegExp {
  // Words within a phrase may be separated by spaces or hyphens.
  const body = normalizedPattern
    .split(/\s+/)
    .filter(Boolean)
    .map(escapeRegExp)
    .join("[\\s-]+");
  // Unicode word boundaries: a pattern only matches whole words or phrases,
  // so "pay" does not match "payday" and "post" does not match "postcode".
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "u");
}

export function matchesAnyPattern(text: string | undefined, patterns: string[]): string | undefined {
  if (!text) return undefined;
  const normalized = normalize(text);
  if (!normalized) return undefined;
  for (const pattern of patterns) {
    const normalizedPattern = normalize(pattern);
    if (!normalizedPattern) continue;
    if (patternRegex(normalizedPattern).test(normalized)) return pattern;
  }
  return undefined;
}
