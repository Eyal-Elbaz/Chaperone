import { describe, expect, test } from "bun:test";
import {
  createLlmClassifier,
  createLlmClassifierFromEnv,
  parseClassification,
} from "../src/llm-classifier";
import type { LlmTarget } from "@chaperone/shared";

const target: LlmTarget = {
  origin: "https://shop.example",
  role: "button",
  name: "Continue",
  visibleText: "Continue",
  sectionLabel: "Delete account",
};

interface CapturedRequest {
  url: string;
  body: {
    model?: string;
    messages?: Array<{ role: string; content: string }>;
  };
}

function mockFetch(responseBody: unknown, status = 200): { fetchImpl: typeof fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) as CapturedRequest["body"] });
    return new Response(JSON.stringify(responseBody), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

function chatResponse(content: string) {
  return { choices: [{ message: { content } }] };
}

describe("parseClassification", () => {
  test("parses a plain JSON answer", () => {
    expect(parseClassification('{"risk":"commit","reason":"deletes the account"}')).toEqual({
      risk: "commit",
      reason: "deletes the account",
    });
  });

  test("extracts JSON from surrounding prose or code fences", () => {
    expect(parseClassification('Sure:\n```json\n{"risk":"commit","reason":"pay"}\n```')).toEqual({
      risk: "commit",
      reason: "pay",
    });
  });

  test("rejects unknown risk values and malformed output", () => {
    expect(parseClassification('{"risk":"totally-safe","reason":"x"}')).toBeUndefined();
    expect(parseClassification("not json")).toBeUndefined();
    expect(parseClassification("")).toBeUndefined();
  });
});

describe("createLlmClassifier", () => {
  test("calls a loopback OpenAI-compatible endpoint and returns the classification", async () => {
    const { fetchImpl, requests } = mockFetch(chatResponse('{"risk":"commit","reason":"section says delete account"}'));
    const classify = createLlmClassifier({
      endpoint: "http://127.0.0.1:11434/v1/chat/completions",
      model: "test-model",
      fetchImpl,
    });
    const result = await classify(target);
    expect(result).toEqual({ risk: "commit", reason: "section says delete account" });
    expect(requests.length).toBe(1);
    expect(requests[0]!.url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(requests[0]!.body.model).toBe("test-model");
    const userMessage = requests[0]!.body.messages?.find((message) => message.role === "user")?.content ?? "";
    expect(userMessage).toContain("Continue");
    expect(userMessage).toContain("Delete account");
    const system = requests[0]!.body.messages?.find((message) => message.role === "system")?.content ?? "";
    expect(system.toLowerCase()).toContain("untrusted");
  });

  test("refuses a non-loopback endpoint without calling it", async () => {
    const { fetchImpl, requests } = mockFetch(chatResponse('{"risk":"commit","reason":"x"}'));
    const logs: string[] = [];
    const classify = createLlmClassifier({
      endpoint: "https://api.example.com/v1/chat/completions",
      fetchImpl,
      logger: (line) => logs.push(line),
    });
    expect(await classify(target)).toBeUndefined();
    expect(requests.length).toBe(0);
    expect(logs.join(" ").toLowerCase()).toContain("disabled");
  });

  test("returns undefined on HTTP failure, invalid body or network error", async () => {
    const badStatus = mockFetch({}, 500);
    const classifyBadStatus = createLlmClassifier({
      endpoint: "http://127.0.0.1:11434/v1/chat/completions",
      fetchImpl: badStatus.fetchImpl,
    });
    expect(await classifyBadStatus(target)).toBeUndefined();

    const garbage = mockFetch(chatResponse("I cannot help with that"));
    const classifyGarbage = createLlmClassifier({
      endpoint: "http://127.0.0.1:11434/v1/chat/completions",
      fetchImpl: garbage.fetchImpl,
    });
    expect(await classifyGarbage(target)).toBeUndefined();

    const throwing = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;
    const classifyThrow = createLlmClassifier({
      endpoint: "http://127.0.0.1:11434/v1/chat/completions",
      fetchImpl: throwing,
    });
    expect(await classifyThrow(target)).toBeUndefined();
  });

  test("times out and returns undefined", async () => {
    const slow = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      await new Promise((resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        setTimeout(resolve, 1000);
      });
      return new Response("{}");
    }) as typeof fetch;
    const classify = createLlmClassifier({
      endpoint: "http://127.0.0.1:11434/v1/chat/completions",
      timeoutMs: 30,
      fetchImpl: slow,
    });
    expect(await classify(target)).toBeUndefined();
  });
});

describe("createLlmClassifierFromEnv", () => {
  test("returns undefined when CHAPERONE_LLM_URL is unset", () => {
    expect(createLlmClassifierFromEnv({})).toBeUndefined();
  });

  test("returns undefined and logs for a non-loopback URL", () => {
    const logs: string[] = [];
    const classifier = createLlmClassifierFromEnv(
      { CHAPERONE_LLM_URL: "https://api.example.com/v1/chat/completions" },
      (line) => logs.push(line),
    );
    expect(classifier).toBeUndefined();
    expect(logs.join(" ").toLowerCase()).toContain("ignoring");
  });

  test("returns a classifier for a loopback URL", () => {
    const classifier = createLlmClassifierFromEnv({
      CHAPERONE_LLM_URL: "http://127.0.0.1:11434/v1/chat/completions",
      CHAPERONE_LLM_MODEL: "my-model",
    });
    expect(typeof classifier).toBe("function");
  });
});
