/**
 * Makes page-derived or agent-derived text safe to display in approval UI.
 *
 * The UI renders everything with textContent, so HTML injection is already
 * impossible. What textContent does not stop is visual spoofing: a bidi
 * override can reverse the rendered order of a label, and zero-width or
 * control characters can hide or reorder what the user thinks they read.
 *
 * Bidi overrides and isolates are removed (they exist only to reorder).
 * Zero-width and control characters are replaced with a visible marker so
 * their presence is itself disclosed. Legitimate RTL text is untouched.
 */

const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;

const VISIBLE_MARKERS: Record<string, string> = {
  "\u200B": "[ZWSP]",
  "\u200C": "[ZWNJ]",
  "\u200D": "[ZWJ]",
  "\u2060": "[WJ]",
  "\u2061": "[INV]",
  "\u2062": "[IT]",
  "\u2063": "[IS]",
  "\u2064": "[IP]",
  "\uFEFF": "[BOM]",
  "\u00AD": "[SHY]",
  "\u0000": "[NUL]",
  "\u0007": "[BEL]",
  "\u0008": "[BS]",
  "\u001B": "[ESC]",
  "\u001F": "[US]",
  "\u007F": "[DEL]",
  "\u0085": "[NEL]",
};

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u0080-\u009F]/g;
const ZERO_WIDTH = /[\u200B\u200C\u200D\u2060-\u2064\uFEFF\u00AD]/g;

function hexMarker(char: string): string {
  return `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`;
}

export function sanitizeUntrusted(input: string, maxLength = 200): string {
  if (typeof input !== "string") return "";
  let output = input.replace(BIDI_CONTROLS, "");
  output = output.replace(ZERO_WIDTH, (char) => VISIBLE_MARKERS[char] ?? hexMarker(char));
  output = output.replace(CONTROL_CHARS, (char) => VISIBLE_MARKERS[char] ?? hexMarker(char));
  // Normalize whitespace after escaping so markers stay glued to their word.
  output = output.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  if (output.length > maxLength) output = `${output.slice(0, maxLength)}…`;
  return output;
}
