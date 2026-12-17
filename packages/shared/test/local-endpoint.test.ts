import { describe, expect, test } from "bun:test";
import { validateLocalEndpointUrl } from "../src/server-url";

describe("validateLocalEndpointUrl", () => {
  const accepted = [
    "http://127.0.0.1:11434/v1/chat/completions",
    "http://localhost:11434/v1/chat/completions",
    "http://[::1]:8080/v1/chat/completions",
    "https://127.0.0.1:8443/v1/chat/completions",
  ];
  for (const url of accepted) {
    test(`accepts loopback ${url}`, () => {
      expect(validateLocalEndpointUrl(url).ok).toBe(true);
    });
  }
  const rejected = [
    "https://api.openai.com/v1/chat/completions",
    "http://192.168.1.10:11434/v1/chat/completions",
    "ws://127.0.0.1:11434",
    "not a url",
    "",
  ];
  for (const url of rejected) {
    test(`rejects ${JSON.stringify(url)}`, () => {
      expect(validateLocalEndpointUrl(url).ok).toBe(false);
    });
  }
});
