import { afterEach, describe, expect, it, vi } from "vitest";
import { GroqLlmProvider } from "@main/providers/groq/groqLlm";
import { GROQ_BASE_URL } from "@main/providers/groq/groqStt";
import { FORMATTER_KEY_REJECTED_REASON } from "@main/providers/formatting-constants";

describe("GroqLlmProvider direct fetch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("includes low reasoning effort for reasoning models and omits it for Llama 4 Scout", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({
      choices: [{ message: { content: "We ship the release to production on Tuesday." } }],
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await GroqLlmProvider.format("we ship the release to production on Tuesday", {
      apiKey: "gsk-test",
      model: "openai/gpt-oss-20b",
      fillerWords: [],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${GROQ_BASE_URL}/chat/completions`);
    const reasoningBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(reasoningBody.reasoning_effort).toBe("low");
    expect(reasoningBody.include_reasoning).toBe(false);

    fetchMock.mockClear();
    await GroqLlmProvider.format("we ship the release to production on Tuesday", {
      apiKey: "gsk-test",
      model: "meta-llama/llama-4-scout-17b-16e-instruct",
      fillerWords: [],
    });

    const nonReasoningBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(nonReasoningBody).not.toHaveProperty("reasoning_effort");
    expect(nonReasoningBody).not.toHaveProperty("include_reasoning");
  });

  it("maps 401 and 403 responses to FORMATTER_KEY_REJECTED_REASON without internal retries", async () => {
    for (const status of [401, 403]) {
      const fetchMock = vi.fn(async () => new Response("{}", { status }));
      vi.stubGlobal("fetch", fetchMock);

      const result = await GroqLlmProvider.format("we ship the release to production on Tuesday", {
        apiKey: "bad-key",
        fillerWords: [],
      });

      expect(result.status).toBe("failed");
      expect(result.reason).toBe(FORMATTER_KEY_REJECTED_REASON);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it("strips reasoning blocks and performs only one call even if words changed", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "<think>internal thought</think>Changed completely." } }],
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await GroqLlmProvider.format("we ship the release to production on Tuesday", {
      apiKey: "gsk-test",
      fillerWords: [],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      status: "ran",
      text: "Changed completely.",
      reason: "Formatted.",
    });
  });
});
