import { stripReasoningBlocks } from "@shared/contentGuard";
import type { FormattingProvider, FormattingResult } from "../types";
import { formatterErrorReason, formatterResult } from "../types";
import {
  EMPTY_REPLY_REASON,
  EMPTY_TRANSCRIPT_REASON,
  FORMATTED_REASON,
  FORMATTING_PROMPT,
  LLM_TIMEOUT_MS,
  MIN_WORDS_FOR_FORMATTING,
  NO_API_KEY_REASON,
  TOO_SHORT_REASON,
} from "../formatting-constants";
import { validateBearerEndpoint } from "../validation";
import { isAbortError, runWithDeadline } from "@main/cancellation";
import { defaultModelFor, modelEntries, providerModels } from "@shared/modelList";
import { GROQ_BASE_URL } from "./groqStt";

const FORMATTING_MODEL = defaultModelFor("cleanup", "groq-llm");

interface GroqChatReply {
  choices?: Array<{ message?: { content?: string | null } }>;
}

// Reasoning models spend seconds thinking on mechanical cleanup unless capped at low effort.
function groqReasoningOptions(model: string): { reasoning_effort?: "low"; include_reasoning?: false } {
  const isReasoning = modelEntries("cleanup", "groq-llm").find((entry) => entry.modelId === model)?.isReasoning === true;
  return isReasoning ? { reasoning_effort: "low", include_reasoning: false } : {};
}

async function requestFormatting(apiKey: string, text: string, prompt: string, model: string, signal?: AbortSignal): Promise<string | null> {
  const data = await runWithDeadline(signal, LLM_TIMEOUT_MS, async (deadlineSignal) => {
    const response = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_completion_tokens: Math.max(256, text.length * 2),
        ...groqReasoningOptions(model),
        messages: [
          { role: "system", content: prompt },
          { role: "user", content: `<transcript>\n${text}\n</transcript>` },
        ],
      }),
      signal: deadlineSignal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error("Groq rejected the API key. Check it in Settings → API & Providers."), { status: response.status });
      }
      if (response.status === 429) {
        throw Object.assign(new Error("Groq rate limit reached."), { status: response.status });
      }
      throw Object.assign(new Error(`Groq API request failed with status ${response.status}.`), { status: response.status });
    }
    return await response.json() as GroqChatReply;
  });
  return stripReasoningBlocks(data.choices?.[0]?.message?.content ?? "") || null;
}

export const GroqLlmProvider: FormattingProvider = {
  id: "groq-llm",
  name: "Groq Llama",
  requiresApiKey: true,
  models: providerModels("cleanup", "groq-llm"),

  async format(rawText, options): Promise<FormattingResult> {
    const text = rawText.trim();
    if (!text) return formatterResult("skipped", text, EMPTY_TRANSCRIPT_REASON);
    if (text.split(/\s+/).length < MIN_WORDS_FOR_FORMATTING) return formatterResult("skipped", text, TOO_SHORT_REASON);
    if (!options.apiKey) return formatterResult("skipped", text, NO_API_KEY_REASON);

    try {
      const model = options.model || FORMATTING_MODEL;
      const formatted = await requestFormatting(options.apiKey, text, options.systemPrompt || FORMATTING_PROMPT, model, options.signal);
      if (!formatted) return formatterResult("failed", text, EMPTY_REPLY_REASON);
      return formatterResult("ran", formatted, FORMATTED_REASON);
    } catch (error) {
      if (options.signal?.aborted || isAbortError(error)) throw error;
      return formatterResult("failed", text, formatterErrorReason(error));
    }
  },

  async isAvailable(): Promise<boolean> {
    return true;
  },

  async validateApiKey(apiKey): Promise<{ valid: boolean; message: string }> {
    return validateBearerEndpoint("Groq", `${GROQ_BASE_URL}/models`, apiKey);
  },
};
