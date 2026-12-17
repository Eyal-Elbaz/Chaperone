import { describe, expect, test } from "bun:test";
import {
  computeChallengeResponse,
  computeServerProof,
  randomNonce,
  verifyChallengeResponse,
  verifyServerProof,
} from "../src/auth";
import { validateServerUrl } from "../src/server-url";
import { RateLimiter } from "../src/rate-limit";

describe("HMAC challenge-response", () => {
  const token = randomNonce(32);

  test("challenge responses are 32-byte base64url", async () => {
    const response = await computeChallengeResponse(token, randomNonce());
    expect(response).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  test("the correct token verifies", async () => {
    const challenge = randomNonce();
    const response = await computeChallengeResponse(token, challenge);
    expect(await verifyChallengeResponse(token, challenge, response)).toBe(true);
  });

  test("a wrong token fails", async () => {
    const challenge = randomNonce();
    const response = await computeChallengeResponse(randomNonce(32), challenge);
    expect(await verifyChallengeResponse(token, challenge, response)).toBe(false);
  });

  test("a replayed response for a different challenge fails", async () => {
    const challengeA = randomNonce();
    const challengeB = randomNonce();
    const response = await computeChallengeResponse(token, challengeA);
    expect(await verifyChallengeResponse(token, challengeB, response)).toBe(false);
  });

  test("nonces are unique", () => {
    expect(randomNonce()).not.toBe(randomNonce());
  });
});

describe("server proof (mutual auth)", () => {
  const token = randomNonce(32);

  test("proofs are 32-byte base64url", async () => {
    const proof = await computeServerProof(token, randomNonce());
    expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  test("the correct token verifies the server proof", async () => {
    const nonce = randomNonce();
    const proof = await computeServerProof(token, nonce);
    expect(await verifyServerProof(token, nonce, proof)).toBe(true);
  });

  test("a wrong token fails the server proof", async () => {
    const nonce = randomNonce();
    const proof = await computeServerProof(randomNonce(32), nonce);
    expect(await verifyServerProof(token, nonce, proof)).toBe(false);
  });

  test("a proof for a different client nonce fails", async () => {
    const proof = await computeServerProof(token, randomNonce());
    expect(await verifyServerProof(token, randomNonce(), proof)).toBe(false);
  });

  test("server proof and extension response are domain-separated", async () => {
    const nonce = randomNonce();
    const response = await computeChallengeResponse(token, nonce);
    const proof = await computeServerProof(token, nonce);
    expect(response).not.toBe(proof);
    expect(await verifyServerProof(token, nonce, response)).toBe(false);
  });
});

describe("validateServerUrl", () => {
  const accepted = [
    "ws://127.0.0.1:47100",
    "ws://localhost:47100",
    "ws://[::1]:47100",
    "wss://127.0.0.1:47100",
  ];
  for (const url of accepted) {
    test(`accepts loopback ${url}`, () => {
      expect(validateServerUrl(url).ok).toBe(true);
    });
  }
  const rejected = [
    "ws://evil.example:47100",
    "ws://192.168.1.10:47100",
    "ws://0.0.0.0:47100",
    "https://127.0.0.1:47100",
    "not a url",
    "",
  ];
  for (const url of rejected) {
    test(`rejects ${JSON.stringify(url)}`, () => {
      expect(validateServerUrl(url).ok).toBe(false);
    });
  }
});

describe("RateLimiter", () => {
  test("allows up to max within the window", () => {
    const limiter = new RateLimiter();
    const now = 1_000_000;
    for (let i = 0; i < 3; i++) expect(limiter.check("click", 3, 1000, now + i).allowed).toBe(true);
    const blocked = limiter.check("click", 3, 1000, now + 10);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
  });

  test("window slides", () => {
    const limiter = new RateLimiter();
    expect(limiter.check("t", 1, 1000, 0).allowed).toBe(true);
    expect(limiter.check("t", 1, 1000, 500).allowed).toBe(false);
    expect(limiter.check("t", 1, 1000, 1001).allowed).toBe(true);
  });

  test("keys are independent", () => {
    const limiter = new RateLimiter();
    expect(limiter.check("a", 1, 1000, 0).allowed).toBe(true);
    expect(limiter.check("b", 1, 1000, 0).allowed).toBe(true);
    expect(limiter.check("a", 1, 1000, 1).allowed).toBe(false);
  });
});
