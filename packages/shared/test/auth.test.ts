import { describe, expect, test } from "bun:test";
import { computeChallengeResponse, randomNonce, verifyChallengeResponse } from "../src/auth";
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
