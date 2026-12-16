const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomNonce(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return toBase64Url(buffer);
}

export async function hmacSha256Base64Url(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return toBase64Url(new Uint8Array(signature));
}

export async function safeEqual(a: string, b: string): Promise<boolean> {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index++) diff |= left[index]! ^ right[index]!;
  return diff === 0;
}

export const CHALLENGE_PREFIX = "chaperone-auth-v1";

export function challengeMessage(challenge: string): string {
  return `${CHALLENGE_PREFIX}:${challenge}`;
}

export async function computeChallengeResponse(token: string, challenge: string): Promise<string> {
  return hmacSha256Base64Url(token, challengeMessage(challenge));
}

export async function verifyChallengeResponse(token: string, challenge: string, response: string): Promise<boolean> {
  const expected = await computeChallengeResponse(token, challenge);
  return safeEqual(expected, response);
}
