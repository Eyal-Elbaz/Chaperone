export type ServerUrlValidation = { ok: true } | { ok: false; reason: string };

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * The MCP bridge is local only. Any URL that is not a loopback ws(s) address
 * would send page data or actions off-machine, so it is rejected outright.
 */
export function validateServerUrl(url: string): ServerUrlValidation {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: "invalid URL" };
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    return { ok: false, reason: "server URL must use ws: or wss:" };
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, reason: "server URL must be a loopback address (127.0.0.1, ::1, or localhost)" };
  }
  return { ok: true };
}

/**
 * Local-only HTTP endpoint validation (used for an optional local LLM
 * classifier). Only loopback http(s) URLs are accepted.
 */
export function validateLocalEndpointUrl(url: string): ServerUrlValidation {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: "invalid URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "endpoint must use http: or https:" };
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, reason: "endpoint must be a loopback address (127.0.0.1, ::1, or localhost)" };
  }
  return { ok: true };
}
