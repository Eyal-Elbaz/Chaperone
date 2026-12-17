import { redactText } from "./redactor";
import { sanitizeUntrusted } from "./untrusted-text";

/**
 * Removes the query string and fragment from a URL before it is returned to
 * the agent. Query strings routinely carry tokens, codes and personal data
 * that the agent has no need to see.
 */
export function stripQueryAndFragment(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    const cut = rawUrl.split(/[?#]/, 1)[0];
    return cut ?? rawUrl;
  }
  parsed.search = "";
  parsed.hash = "";
  parsed.username = "";
  parsed.password = "";
  return parsed.toString();
}

/**
 * The URL shown to the user when approving a navigation: the full path,
 * query and fragment stay visible so the user can see exactly where the tab
 * would go, while credentials are removed and secret-looking values and
 * invisible characters are neutralized.
 */
export function sanitizeUrlForApproval(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return sanitizeUntrusted(rawUrl, 2048);
  }
  parsed.username = "";
  parsed.password = "";
  const cleaned = sanitizeUntrusted(parsed.toString(), 2048);
  return redactText(cleaned, { maskEmail: false, maskPhone: false });
}
