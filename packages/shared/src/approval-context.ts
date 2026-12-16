/**
 * Heuristically decides whether an element's accessible name disagrees with
 * the text it displays. A mismatch is not proof of malice, but it is exactly
 * what a spoofed control looks like, so approvals surface it as a warning.
 */

const HEBREW = /[\u0590-\u05FF]/;
// Hebrew words are built on roots with inserted vowel letters; dropping them
// lets "מחק" (delete, imperative) match "מחיקת" (delete, construct form).
const HEBREW_MATRES = /[\u05D9\u05D5\u05D4]/g;

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function reduceHebrew(text: string): string {
  return text.replace(HEBREW_MATRES, "");
}

export function namesMismatch(name: string, visibleText: string): boolean {
  let normalizedName = normalize(name);
  let normalizedVisible = normalize(visibleText);
  if (!normalizedName || !normalizedVisible) return false;
  if (HEBREW.test(normalizedName) || HEBREW.test(normalizedVisible)) {
    normalizedName = reduceHebrew(normalizedName);
    normalizedVisible = reduceHebrew(normalizedVisible);
    if (!normalizedName || !normalizedVisible) return false;
  }
  if (normalizedName === normalizedVisible) return false;
  // Substrings are fine: "Delete" vs "Delete account" is a normal abbreviation.
  if (normalizedVisible.includes(normalizedName) || normalizedName.includes(normalizedVisible)) return false;
  return true;
}
