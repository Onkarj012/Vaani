import { captureSessionSettings } from "@shared/sessionSettings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@shared/defaults";
import type { AudioClip, FormattingOptions, TranscriptionResult } from "@shared/types";
import type { FormattingProvider, TranscriptionProvider } from "@main/providers/types";
import { createCancellationScope } from "@main/cancellation";
import { AnthropicLlmProvider } from "@main/providers/anthropic/anthropicLlm";
import { OpenRouterLlmProvider } from "@main/providers/openrouter/openRouterLlm";
import { OpenAILlmProvider } from "@main/providers/openai/openaiLlm";
import { GroqLlmProvider } from "@main/providers/groq/groqLlm";
import { ALREADY_CLEAN_REASON, FORMATTER_KEY_REJECTED_REASON } from "@main/providers/formatting-constants";

const registryState = vi.hoisted(() => ({
  providers: new Map<string, TranscriptionProvider>(),
  formattingProviders: new Map<string, FormattingProvider>(),
}));

vi.mock("@main/providers", () => ({
  getProviderRegistry: () => ({
    getTranscription: (id: string) => registryState.providers.get(id),
    getFormatting: (id: string) => registryState.formattingProviders.get(id),
  }),
}));

function provider(id: string, transcribe: TranscriptionProvider["transcribe"], requiresApiKey = true): TranscriptionProvider {
  return {
    id,
    name: id,
    requiresApiKey,
    models: [],
    transcribe,
    isAvailable: vi.fn(async () => true),
  };
}

// Fake formatter that returns plain text, reported as a formatter that ran.
function formattingProvider(
  id: string,
  format: (rawText: string, options: FormattingOptions & { apiKey?: string }) => Promise<string>,
  requiresApiKey = true,
): FormattingProvider {
  return {
    id,
    name: id,
    requiresApiKey,
    models: [],
    format: async (rawText, options) => ({ status: "ran", text: await format(rawText, options), reason: "Formatted." }),
    isAvailable: vi.fn(async () => true),
  };
}

const clip: AudioClip = { pcmData: [0.1, 0.2], sampleRate: 16_000, durationSeconds: 1, rmsFrames: [0.1] };
const contextClip: AudioClip = { pcmData: new Array(32_000).fill(0.1), sampleRate: 16_000, durationSeconds: 2, rmsFrames: new Array(100).fill(0.1) };

describe("TranscriptionService failover chain", () => {
  beforeEach(() => {
    registryState.providers.clear();
    registryState.formattingProviders.clear();
  });

  it("keeps the captured route and language while resolving the current credential", async () => {
    const settings = { ...DEFAULT_SETTINGS, transcriptionProvider: "groq", language: "hi", groqApiKey: "old-key", failoverEnabled: false };
    const snapshot = captureSessionSettings(settings);
    settings.transcriptionProvider = "openai";
    settings.language = "en";
    settings.groqApiKey = "rotated-key";
    const transcribe = vi.fn(async () => ({ rawText: "hello", formattedText: "hello", language: "hi" }));
    const other = vi.fn();
    registryState.providers.set("groq", provider("groq", transcribe));
    registryState.providers.set("openai", provider("openai", other));
    const { TranscriptionService } = await import("@main/transcription");
    await new TranscriptionService(() => settings).transcribe(clip, { sessionSettings: snapshot });
    expect(transcribe).toHaveBeenCalledWith(clip, expect.objectContaining({ language: "hi", apiKey: "rotated-key" }));
    expect(other).not.toHaveBeenCalled();
  });

  it("keeps the captured formatter model and prompt", async () => {
    const settings = { ...DEFAULT_SETTINGS, transcriptionProvider: "groq", formattingProvider: "groq-llm", groqApiKey: "key", formattingModel: "original-model", customPrompt: "original-prompt" };
    const snapshot = captureSessionSettings(settings);
    settings.formattingProvider = "openai-llm";
    settings.formattingModel = "new-model";
    settings.customPrompt = "new-prompt";
    const format = vi.fn(async (text: string) => text);
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", format));
    const { TranscriptionService } = await import("@main/transcription");
    await new TranscriptionService(() => settings).formatTranscript("hello", { sessionSettings: snapshot });
    expect(format).toHaveBeenCalledWith("hello", expect.objectContaining({ model: "original-model", systemPrompt: expect.stringMatching(/^original-prompt/) }));
  });

  it("keeps the live session route after offline mode is enabled during a request", async () => {
    const settings = { ...DEFAULT_SETTINGS, transcriptionProvider: "groq", groqApiKey: "key", failoverEnabled: true, providerApiKeys: [{ providerId: "openrouter", key: "other-key" }] };
    const other = vi.fn(async () => ({ rawText: "fallback", formattedText: "fallback", language: "en" }));
    registryState.providers.set("groq", provider("groq", vi.fn(async () => {
      settings.offlineMode = "always-offline";
      throw new Error("failed");
    })));
    registryState.providers.set("openrouter", provider("openrouter", other));
    const { TranscriptionService } = await import("@main/transcription");
    await expect(new TranscriptionService(() => settings).transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });
    expect(other).toHaveBeenCalledOnce();
  });

  it("does not start a provider for a pre-cancelled request", async () => {
    const transcribe = vi.fn();
    registryState.providers.set("groq", provider("groq", transcribe));
    const { TranscriptionService } = await import("@main/transcription");
    const controller = new AbortController();
    controller.abort();
    await expect(new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", groqApiKey: "key" })).transcribe(clip, { signal: controller.signal })).rejects.toThrow();
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("skips captured cloud formatting when current consent requires offline", async () => {
    const settings = { ...DEFAULT_SETTINGS, transcriptionProvider: "groq", groqApiKey: "key" };
    const snapshot = captureSessionSettings(settings);
    settings.offlineMode = "always-offline";
    const format = vi.fn();
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", format));
    const { TranscriptionService } = await import("@main/transcription");
    await expect(new TranscriptionService(() => settings).formatTranscript("raw text", { sessionSettings: snapshot })).resolves.toBe("raw text");
    expect(format).not.toHaveBeenCalled();
  });

  it("returns the primary provider result when it succeeds", async () => {
    const primaryTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "primary",
      formattedText: "primary",
      language: "en",
    }));
    registryState.providers.set("openai", provider("openai", primaryTranscribe));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "openai",
      providerApiKeys: [{ providerId: "openai", key: "openai-key" }],
    }));

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
    expect(primaryTranscribe).toHaveBeenCalledWith(clip, expect.objectContaining({ apiKey: "openai-key" }));
  });

  it("passes vocabulary context to STT instead of the LLM formatting prompt", async () => {
    const primaryTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "open GitHub",
      formattedText: "open GitHub",
      language: "en",
    }));
    registryState.providers.set("groq", provider("groq", primaryTranscribe));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      customPrompt: "Turn this into bullet points and clean up grammar.",
      customCorrections: [{ spoken: "get hub", written: "GitHub" }],
      snippets: [{ trigger: "email", content: "onkar@example.com" }],
      groqApiKey: "groq-key",
    }));

    await service.transcribe(contextClip, { speechContext: { trimmedDurationSeconds: 2, speechGatePassed: true } });

    expect(primaryTranscribe).toHaveBeenCalledWith(contextClip, expect.objectContaining({
      prompt: "GitHub",
    }));
    expect(primaryTranscribe).not.toHaveBeenCalledWith(contextClip, expect.objectContaining({
      prompt: expect.stringContaining("bullet points"),
    }));
  });

  it("excludes risky or oversized terms from STT vocabulary context", async () => {
    const primaryTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "open GitHub",
      formattedText: "open GitHub",
      language: "en",
    }));
    registryState.providers.set("groq", provider("groq", primaryTranscribe));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      customCorrections: [
        { spoken: "get hub", written: "GitHub" },
        { spoken: "it", written: "1 It" },
        { spoken: "long", written: "alpha beta gamma delta" },
        { spoken: "wide", written: "supercalifragilistic-expialidocious-overflow" },
      ],
      snippets: [{ trigger: "ok", content: "release notes" }],
      groqApiKey: "groq-key",
    }));

    await service.transcribe(contextClip, { speechContext: { trimmedDurationSeconds: 2, speechGatePassed: true } });

    expect(primaryTranscribe).toHaveBeenCalledWith(contextClip, expect.objectContaining({
      prompt: "GitHub",
    }));
  });

  it("sends vocabulary context on short clips and omits it when the speech gate fails", async () => {
    const primaryTranscribe = vi.fn<TranscriptionProvider["transcribe"]>(async (): Promise<TranscriptionResult> => ({
      rawText: "hello", formattedText: "hello", language: "en",
    }));
    registryState.providers.set("groq", provider("groq", primaryTranscribe));
    const { TranscriptionService, buildSpeechContextPrompt } = await import("@main/transcription");
    const settings = {
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      groqApiKey: "groq-key",
      customCorrections: [{ spoken: "get hub", written: "GitHub" }],
      snippets: [{ trigger: "email", content: "private snippet content" }],
    };
    const service = new TranscriptionService(() => settings);

    expect(buildSpeechContextPrompt(settings, { trimmedDurationSeconds: 1.99, speechGatePassed: true })).toBe("GitHub");
    expect(buildSpeechContextPrompt(settings, { trimmedDurationSeconds: 2, speechGatePassed: false })).toBeUndefined();

    await service.transcribe(clip, { speechContext: { trimmedDurationSeconds: 1, speechGatePassed: true } });
    await service.transcribe(contextClip, { speechContext: { trimmedDurationSeconds: 2, speechGatePassed: false } });
    await service.transcribe(contextClip);
    expect(primaryTranscribe.mock.calls.map(([, options]) => options.prompt)).toEqual(["GitHub", undefined, undefined]);
  });

  it("falls through from a failing primary provider to the next configured fallback", async () => {
    const openaiTranscribe = vi.fn(async () => {
      throw new Error("temporary outage");
    });
    const groqTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "fallback",
      formattedText: "fallback",
      language: "en",
    }));
    registryState.providers.set("openai", provider("openai", openaiTranscribe));
    registryState.providers.set("groq", provider("groq", groqTranscribe));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "openai",
      failoverEnabled: true,
      groqApiKey: "groq-key",
      providerApiKeys: [{ providerId: "openai", key: "openai-key" }],
    }));

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });
    expect(openaiTranscribe).toHaveBeenCalledTimes(1);
    expect(groqTranscribe).toHaveBeenCalledTimes(1);
  });

  it("sends the second STT request to the fallback when the primary comes back suspicious", async () => {
    const openaiTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "thank you",
      formattedText: "thank you",
      language: "en",
      quality: {
        provider: "openai",
        attemptCount: 1,
        supportsConfidence: true,
        noSpeechProbability: 0.9,
        transcriptLength: 9,
      },
    }));
    const groqTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "real fallback",
      formattedText: "real fallback",
      language: "en",
    }));
    registryState.providers.set("openai", provider("openai", openaiTranscribe));
    registryState.providers.set("groq", provider("groq", groqTranscribe));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "openai",
      failoverEnabled: true,
      groqApiKey: "groq-key",
      providerApiKeys: [{ providerId: "openai", key: "openai-key" }],
    }));

    const result = await service.transcribe(clip, {
      rejectResult: (candidate) => candidate.quality?.noSpeechProbability === 0.9,
      retryClip: { ...clip, durationSeconds: 2 },
    });

    // The primary gets one attempt because a fallback is left, so the second request goes to the fallback.
    expect(result.rawText).toBe("real fallback");
    expect(openaiTranscribe).toHaveBeenCalledTimes(1);
    expect(openaiTranscribe).toHaveBeenCalledWith(clip, expect.anything());
    expect(groqTranscribe).toHaveBeenCalledTimes(1);
    expect(result.providerAttempts).toHaveLength(2);
  });

  it("makes at most two STT requests for a suspicious transcript with a single provider", async () => {
    const groqTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "thank you",
      formattedText: "thank you",
      language: "en",
      quality: {
        provider: "groq",
        attemptCount: 1,
        supportsConfidence: true,
        noSpeechProbability: 0.9,
        transcriptLength: 9,
      },
    }));
    registryState.providers.set("groq", provider("groq", groqTranscribe));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      failoverEnabled: false,
      groqApiKey: "groq-key",
    }));

    const result = await service.transcribe(clip, {
      rejectResult: (candidate) => candidate.quality?.noSpeechProbability === 0.9,
      retryClip: { ...clip, durationSeconds: 2 },
    });

    expect(groqTranscribe).toHaveBeenCalledTimes(2);
    expect(result.rawText).toBe("thank you");
    expect(result.providerAttempts).toHaveLength(2);
  });

  it("retries the same provider when no fallback is enabled", async () => {
    const openaiTranscribe = vi.fn()
      .mockResolvedValueOnce({
        rawText: "thank you",
        formattedText: "thank you",
        language: "en",
        quality: {
          provider: "openai",
          attemptCount: 1,
          supportsConfidence: true,
          noSpeechProbability: 0.9,
          transcriptLength: 9,
        },
      } satisfies TranscriptionResult)
      .mockResolvedValueOnce({
        rawText: "actual words",
        formattedText: "actual words",
        language: "en",
      } satisfies TranscriptionResult);
    const groqTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "fallback",
      formattedText: "fallback",
      language: "en",
    }));
    registryState.providers.set("openai", provider("openai", openaiTranscribe));
    registryState.providers.set("groq", provider("groq", groqTranscribe));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "openai",
      failoverEnabled: false,
      groqApiKey: "groq-key",
      providerApiKeys: [{ providerId: "openai", key: "openai-key" }],
    }));

    const result = await service.transcribe(clip, {
      rejectResult: (candidate) => candidate.rawText === "thank you",
      retryClip: { ...clip, durationSeconds: 2 },
    });

    expect(result.rawText).toBe("actual words");
    expect(openaiTranscribe).toHaveBeenCalledTimes(2);
    expect(groqTranscribe).not.toHaveBeenCalled();
    expect(result.quality?.attemptCount).toBe(2);
    expect(result.providerAttempts).toHaveLength(2);
  });

  it("honors always-offline by routing only to local whisper", async () => {
    const groqTranscribe = vi.fn();
    const cloudFormat = vi.fn(async () => "cloud output");
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", cloudFormat));
    const localTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "local",
      formattedText: "local",
      language: "en",
    }));
    registryState.providers.set("groq", provider("groq", groqTranscribe));
    registryState.providers.set("local-whisper", provider("local-whisper", localTranscribe, false));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      offlineMode: "always-offline",
      groqApiKey: "groq-key",
    }));

    const transcript = await service.transcribe(clip);
    expect(transcript.rawText).toBe("local");
    await expect(service.formatTranscriptDetailed(transcript.rawText)).resolves.toEqual({
      text: "local",
      formatterUsed: "none",
      formatterStatus: "skipped",
      formatterStatusReason: "Offline mode is on.",
    });
    expect(groqTranscribe).not.toHaveBeenCalled();
    expect(localTranscribe).toHaveBeenCalledTimes(1);
    expect(cloudFormat).not.toHaveBeenCalled();
  });

  it("uses the captured local model on live transcription and reserves the restore error for recovery", async () => {
    const settings = { ...DEFAULT_SETTINGS, transcriptionProvider: "groq", offlineMode: "always-offline" as const, localWhisperModel: "small.en" };
    const snapshot = captureSessionSettings(settings);
    settings.localWhisperModel = "base.en";
    const local = vi.fn(async () => ({ rawText: "captured", formattedText: "captured", language: "en" }));
    registryState.providers.set("local-whisper", provider("local-whisper", local, false));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => settings);
    await expect(service.transcribe(clip, { sessionSettings: snapshot })).resolves.toMatchObject({ rawText: "captured" });
    expect(local).toHaveBeenCalledOnce();
    expect(local).toHaveBeenCalledWith(clip, expect.objectContaining({ model: "small.en" }));
    await expect(service.transcribe(clip, { sessionSettings: snapshot, recovery: true })).rejects.toThrow("Restore local model");
  });

  it("does not fall back to cloud when offline transcription fails", async () => {
    const cloudTranscribe = vi.fn();
    registryState.providers.set("groq", provider("groq", cloudTranscribe));
    registryState.providers.set("local-whisper", provider("local-whisper", vi.fn(async () => {
      throw new Error("local model unavailable");
    }), false));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      offlineMode: "always-offline",
      failoverEnabled: true,
      groqApiKey: "groq-key",
    }));

    await expect(service.transcribe(clip)).rejects.toThrow("local model unavailable");
    expect(cloudTranscribe).not.toHaveBeenCalled();
  });

  it.each(["groq-llm", "openai-llm", "anthropic", "openrouter", "keyless-remote"])(
    "skips %s formatting in offline mode without looking up credentials",
    async (formattingId) => {
      const format = vi.fn(async () => "unexpected remote result");
      registryState.formattingProviders.set(formattingId, formattingProvider(formattingId, format, formattingId !== "keyless-remote"));
      const { CredentialsStore, MemoryCredentialBackend } = await import("@main/store/credentials");
      const getCredential = vi.spyOn(CredentialsStore.prototype, "get");
      const { TranscriptionService } = await import("@main/transcription");
      const service = new TranscriptionService(() => ({
        ...DEFAULT_SETTINGS,
        transcriptionProvider: "groq",
        offlineMode: "always-offline",
        formattingProvider: formattingId,
      }), new CredentialsStore(new MemoryCredentialBackend()));
      const rawText = "Keep this identifier release_v1.3\n\nआणि हा मजकूर";

      await expect(service.formatTranscriptDetailed(rawText)).resolves.toEqual({
        text: rawText,
        formatterUsed: "none",
        formatterStatus: "skipped",
        formatterStatusReason: "Offline mode is on.",
      });
      expect(getCredential).not.toHaveBeenCalled();
      expect(format).not.toHaveBeenCalled();
    },
  );

  it.each(["auto", "always-online"] as const)("keeps cloud formatting available in %s mode", async (offlineMode) => {
    const format = vi.fn(async (text: string) => text);
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", format));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", formattingProvider: "groq-llm", offlineMode, groqApiKey: "groq-key" }));

    await expect(service.formatTranscriptDetailed("Keep this text unchanged when the formatter runs here")).resolves.toMatchObject({ formatterUsed: "llm" });
    expect(format).toHaveBeenCalledTimes(1);
  });

  it("flags a result where one paragraph kept formatter output and another did not", async () => {
    const format = vi.fn<FormattingProvider["format"]>()
      .mockResolvedValueOnce({ status: "ran", text: "First paragraph.", reason: "Formatted." })
      .mockResolvedValueOnce({ status: "failed", text: "Second paragraph.", reason: "Formatter problem." });
    registryState.formattingProviders.set("groq-llm", { id: "groq-llm", name: "groq-llm", requiresApiKey: true, models: [], format, isAvailable: vi.fn(async () => true) });
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", formattingProvider: "groq-llm", groqApiKey: "groq-key" }));

    await expect(service.formatTranscriptDetailed("First paragraph.\n\nSecond paragraph.")).resolves.toMatchObject({
      formatterUsed: "none",
      partiallyFormatted: true,
    });
  });

  it.each(["failed", "rejected"] as const)("reports a %s paragraph even when another paragraph formatted", async (status) => {
    const format = vi.fn<FormattingProvider["format"]>()
      .mockResolvedValueOnce({ status: "ran", text: "First paragraph.", reason: "Formatted." })
      .mockResolvedValueOnce({ status, text: "Second paragraph.", reason: "Formatter problem." });
    registryState.formattingProviders.set("groq-llm", { id: "groq-llm", name: "groq-llm", requiresApiKey: true, models: [], format, isAvailable: vi.fn(async () => true) });
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", formattingProvider: "groq-llm", groqApiKey: "groq-key" }));

    await expect(service.formatTranscriptDetailed("First paragraph.\n\nSecond paragraph.")).resolves.toMatchObject({
      formatterUsed: "none",
      formatterStatus: status,
      formatterStatusReason: "Formatter problem.",
    });
    expect(format).toHaveBeenCalledTimes(2);
  });

  it("honors cancellation when skipping offline formatting", async () => {
    const { TranscriptionService, TranscriptionCancelledError } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", offlineMode: "always-offline" }));
    const controller = new AbortController();
    controller.abort();

    await expect(service.formatTranscriptDetailed("private text", { signal: controller.signal })).rejects.toBeInstanceOf(TranscriptionCancelledError);
  });

  it.each(["auto", "always-online"] as const)("never uses local whisper as an automatic fallback in %s mode", async (offlineMode) => {
    registryState.providers.set("groq", provider("groq", vi.fn(async () => {
      throw new Error("cloud down");
    })));
    const localTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "local",
      formattedText: "local",
      language: "en",
    }));
    registryState.providers.set("local-whisper", provider("local-whisper", localTranscribe, false));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      offlineMode,
      failoverEnabled: true,
      groqApiKey: "groq-key",
    }));

    await expect(service.transcribe(clip)).rejects.toThrow("cloud down");
    expect(localTranscribe).not.toHaveBeenCalled();
  });

  it("uses a per-app provider override as the primary provider", async () => {
    const openaiTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "override",
      formattedText: "override",
      language: "en",
    }));
    const groqTranscribe = vi.fn();
    registryState.providers.set("openai", provider("openai", openaiTranscribe));
    registryState.providers.set("groq", provider("groq", groqTranscribe));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      providerApiKeys: [{ providerId: "openai", key: "openai-key" }],
      groqApiKey: "groq-key",
    }));

    await expect(service.transcribe(clip, { providerOverride: "openai" })).resolves.toMatchObject({ rawText: "override" });
    expect(openaiTranscribe).toHaveBeenCalledTimes(1);
    expect(groqTranscribe).not.toHaveBeenCalled();
  });

  // Long live recordings must retain every sample without sending extra chunk requests.
  it("caps long live dictation at two whole-recording requests including fallback", async () => {
    const groqTranscribe = vi.fn(async (): Promise<TranscriptionResult> => {
      throw new Error("Request timed out.");
    });
    const fallbackTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "full recording", formattedText: "full recording", language: "en",
    }));
    registryState.providers.set("groq", provider("groq", groqTranscribe));
    registryState.providers.set("openrouter", provider("openrouter", fallbackTranscribe));
    const { TranscriptionService } = await import("@main/transcription");
    const longClip: AudioClip = {
      pcmData: new Array(60 * 16_000).fill(0.1), sampleRate: 16_000, durationSeconds: 60, rmsFrames: [],
    };
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS, groqApiKey: "groq-key",
      providerApiKeys: [{ providerId: "openrouter", key: "router-key" }],
    }));

    const result = await service.transcribe(longClip);

    expect(groqTranscribe).toHaveBeenCalledExactlyOnceWith(longClip, expect.anything());
    expect(fallbackTranscribe).toHaveBeenCalledExactlyOnceWith(longClip, expect.anything());
    expect(result).toMatchObject({ rawText: "full recording" });
    expect(result.providerAttempts).toHaveLength(2);
  });

  it("chunks long recovery recordings at silence-snapped boundaries and merges the full transcript in order", async () => {
    const groqTranscribe = vi.fn(async (nextClip: AudioClip): Promise<TranscriptionResult> => {
      const chunkNumber = groqTranscribe.mock.calls.length;
      return {
        rawText: `chunk-${chunkNumber}`,
        formattedText: `chunk-${chunkNumber}`,
        language: "en",
        quality: {
          provider: "groq",
          attemptCount: 1,
          supportsConfidence: true,
          avgLogprob: -0.2,
          compressionRatio: 1,
          noSpeechProbability: 0,
          segmentCount: 1,
          transcriptLength: nextClip.pcmData.length,
        },
      };
    });
    registryState.providers.set("groq", provider("groq", groqTranscribe));
    const { TranscriptionService } = await import("@main/transcription");
    const longClip: AudioClip = {
      pcmData: new Array(160 * 16_000).fill(0.1),
      sampleRate: 16_000,
      durationSeconds: 160,
      rmsFrames: new Array(8_000).fill(0.1),
    };
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      groqApiKey: "groq-key",
    }));

    const result = await service.transcribe(longClip, { recovery: true });

    expect(groqTranscribe).toHaveBeenCalledTimes(6);
    expect(groqTranscribe.mock.calls.map(([candidate]) => Math.round(candidate.durationSeconds))).toEqual([28, 28, 28, 28, 28, 20]);
    expect(result.rawText).toBe("chunk-1 chunk-2 chunk-3 chunk-4 chunk-5 chunk-6");
    expect(result.quality?.segmentCount).toBe(6);
    expect(result.quality?.chunkCount).toBe(6);
    expect(result.quality?.chunkOverlapSeconds).toBe(2);
  });

  it("does not issue another chunk request after the transcription deadline", async () => {
    vi.useFakeTimers();
    try {
      const groqTranscribe = vi.fn(() => new Promise<TranscriptionResult>((resolve) => {
        setTimeout(() => resolve({ rawText: "chunk", formattedText: "chunk", language: "en" }), 50_000);
      }));
      registryState.providers.set("groq", provider("groq", groqTranscribe));
      const { TranscriptionService, getTranscriptionTimeoutMs } = await import("@main/transcription");
      const longClip: AudioClip = {
        pcmData: new Array(181 * 16_000).fill(0.1),
        sampleRate: 16_000,
        durationSeconds: 181,
        rmsFrames: [],
      };
      const service = new TranscriptionService(() => ({
        ...DEFAULT_SETTINGS,
        transcriptionProvider: "groq",
        groqApiKey: "groq-key",
      }));
      const deadlineAt = Date.now() + getTranscriptionTimeoutMs(longClip);
      const result = service.transcribe(longClip, { deadlineAt, recovery: true });
      const timedOut = expect(result).rejects.toThrow("Transcription deadline exceeded.");

      await vi.advanceTimersByTimeAsync(50_000);
      expect(groqTranscribe).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(50_000);

      await timedOut;
      expect(groqTranscribe).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("budgets all three overlapping chunks in a 58.1-second clip", async () => {
    const { getTranscriptionTimeoutMs, splitAudioClip } = await import("@main/transcription");
    const clip: AudioClip = { pcmData: new Array(581).fill(0.1), sampleRate: 10, durationSeconds: 58.1, rmsFrames: [] };

    expect(splitAudioClip(clip, 30, 2)).toHaveLength(3);
    expect(getTranscriptionTimeoutMs(clip)).toBe(50_000);
  });

  it("deduplicates overlapped words when merging recovery chunks", async () => {
    const transcripts = [
      "alpha beta gamma delta",
      "beta gamma delta epsilon zeta",
      "delta epsilon zeta eta",
    ];
    const groqTranscribe = vi.fn(async (): Promise<TranscriptionResult> => {
      const index = groqTranscribe.mock.calls.length - 1;
      const rawText = transcripts[index] ?? "";
      return {
        rawText,
        formattedText: rawText,
        language: "en",
        quality: {
          provider: "groq",
          attemptCount: 1,
          supportsConfidence: true,
          avgLogprob: -0.2,
          compressionRatio: 1,
          noSpeechProbability: 0,
          segmentCount: 1,
          transcriptLength: rawText.length,
        },
      };
    });
    registryState.providers.set("groq", provider("groq", groqTranscribe));
    const { TranscriptionService } = await import("@main/transcription");
    const longClip: AudioClip = {
      pcmData: new Array(62 * 16_000).fill(0.1),
      sampleRate: 16_000,
      durationSeconds: 62,
      rmsFrames: new Array(3_100).fill(0.1),
    };
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      groqApiKey: "groq-key",
    }));

    const result = await service.transcribe(longClip, { recovery: true });

    expect(groqTranscribe).toHaveBeenCalledTimes(3);
    expect(result.rawText).toBe("alpha beta gamma delta epsilon zeta eta");
  });

  it("skips providers that require an API key when no key resolves", async () => {
    const openaiTranscribe = vi.fn();
    registryState.providers.set("openai", provider("openai", openaiTranscribe));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "openai",
      groqApiKey: "",
      providerApiKeys: [],
    }));

    await expect(service.transcribe(clip)).rejects.toThrow("OpenAI Whisper needs an API key. Add it in Settings → API & Providers.");
    expect(openaiTranscribe).not.toHaveBeenCalled();
  });

  it("names an unavailable provider as Settings shows it and falls back to the id for unknown providers", async () => {
    const { TranscriptionService } = await import("@main/transcription");
    const settings = { ...DEFAULT_SETTINGS, failoverEnabled: false };

    await expect(new TranscriptionService(() => ({ ...settings, transcriptionProvider: "deepgram" })).transcribe(clip))
      .rejects.toThrow("Deepgram is not available right now. Pick another provider in Settings → API & Providers.");
    await expect(new TranscriptionService(() => ({ ...settings, transcriptionProvider: "mystery-stt" })).transcribe(clip))
      .rejects.toThrow("mystery-stt is not available right now.");
  });

  it("treats a request deadline as a retryable network failure, not a permanent one", async () => {
    const { classifyTranscriptionError } = await import("@main/transcription");
    expect(classifyTranscriptionError(new Error("Request timed out."))).toEqual({ class: "transient_network", retryable: true, permanent: false });
  });

  it("surfaces the last provider error when every configured provider fails", async () => {
    registryState.providers.set("groq", provider("groq", vi.fn(async () => {
      throw new Error("first failure");
    })));
    registryState.providers.set("openrouter", provider("openrouter", vi.fn(async () => {
      throw new Error("last failure");
    })));
    const { TranscriptionChainError, TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      failoverEnabled: true,
      groqApiKey: "groq-key",
      providerApiKeys: [{ providerId: "openrouter", key: "openrouter-key" }],
    }));

    const failure = await service.transcribe(clip).catch((error: unknown) => error);
    if (!(failure instanceof TranscriptionChainError)) throw new Error("expected a TranscriptionChainError");
    expect(failure.message).toBe("last failure");
    // The trace needs every provider's error, not only the last one.
    expect(failure.providerAttempts.map(a => [a.provider, a.error])).toEqual([
      ["groq", "first failure"],
      ["openrouter", "last failure"],
    ]);
  });

  it("falls back from a rejected Groq key to OpenRouter", async () => {
    const openRouterTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "from openrouter", formattedText: "from openrouter", language: "en",
    }));
    registryState.providers.set("openrouter", provider("openrouter", openRouterTranscribe));
    const { GroqSttProvider } = await import("@main/providers/groq/groqStt");
    registryState.providers.set("groq", GroqSttProvider);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    const { TranscriptionService } = await import("@main/transcription");

    try {
      const service = new TranscriptionService(() => ({
        ...DEFAULT_SETTINGS,
        transcriptionProvider: "groq",
        failoverEnabled: true,
        groqApiKey: "bad-key",
        providerApiKeys: [{ providerId: "openrouter", key: "openrouter-key" }],
      }));

      const result = await service.transcribe(clip);

      expect(result.rawText).toBe("from openrouter");
      expect(openRouterTranscribe).toHaveBeenCalledTimes(1);
      expect(result.providerAttempts?.map((attempt) => [attempt.provider, attempt.errorClass])).toEqual([
        ["groq", "authentication"],
        ["openrouter", undefined],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends Hindi and Marathi dictation to the large Groq model first", async () => {
    const groqTranscribe = vi.fn(async (): Promise<TranscriptionResult> => ({
      rawText: "नमस्ते", formattedText: "नमस्ते", language: "hi",
    }));
    registryState.providers.set("groq", provider("groq", groqTranscribe));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", groqApiKey: "groq-key", language: "hi" }));

    await service.transcribe(clip);

    expect(groqTranscribe).toHaveBeenCalledTimes(1);
    expect(groqTranscribe).toHaveBeenCalledWith(clip, expect.objectContaining({ model: "whisper-large-v3" }));
  });

  it("marks content-guard rejection as literal fallback", async () => {
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", vi.fn(async () => "This.")));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      formattingProvider: "groq-llm",
      groqApiKey: "groq-key",
    }));

    const result = await service.formatTranscriptDetailed("um I like this");

    // The rejected reply is replaced by the transcript with speech noise removed by fixed rules.
    expect(result).toEqual({
      text: "I like this",
      formatterUsed: "guard-fallback",
      formatterStatus: "rejected",
      formatterStatusReason: "The formatter dropped too many words.",
      contentGuardVerdict: { passed: false, missingWords: ["i", "like"] },
    });
  });

  it("keeps literal text when the formatter drops a filler with cleanup off", async () => {
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", vi.fn(async () => "I like this.")));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      formattingProvider: "groq-llm",
      groqApiKey: "groq-key",
      cleanupEnabled: false,
    }));

    const result = await service.formatTranscriptDetailed("um I like this");

    expect(result).toEqual({
      text: "um I like this",
      formatterUsed: "guard-fallback",
      formatterStatus: "rejected",
      formatterStatusReason: "The formatter changed words in the transcript.",
      contentGuardVerdict: { passed: false, missingWords: ["um"] },
    });
  });

  it("falls back to corrected raw text when the formatter omits a number", async () => {
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", vi.fn(async () => "We ship boxes Tuesday.")));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", formattingProvider: "groq-llm", groqApiKey: "groq-key" }));

    expect(await service.formatTranscriptDetailed("uh we ship 2 boxes Tuesday")).toEqual({
      text: "we ship 2 boxes Tuesday",
      formatterUsed: "guard-fallback",
      formatterStatus: "rejected",
      formatterStatusReason: "The formatter changed a number or a negation.",
      contentGuardVerdict: { passed: false, missingWords: ["2"] },
    });
  });

  it("rejects a formatter reply that adds a negation and inserts the literal text", async () => {
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", vi.fn(async () => "Do not send the report today.")));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", formattingProvider: "groq-llm", groqApiKey: "groq-key" }));

    expect(await service.formatTranscriptDetailed("uh send the report today")).toMatchObject({
      text: "send the report today",
      formatterUsed: "guard-fallback",
      formatterStatus: "rejected",
    });
  });

  it("rejects a dropped Devanagari negation", async () => {
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", vi.fn(async () => "मुझे कल ऑफिस जाना है।")));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", formattingProvider: "groq-llm", groqApiKey: "groq-key" }));

    expect(await service.formatTranscriptDetailed("मुझे कल ऑफिस नहीं जाना है")).toMatchObject({
      text: "मुझे कल ऑफिस नहीं जाना है",
      formatterStatus: "rejected",
    });
  });

  it("removes reasoning text from an accepted formatter reply", async () => {
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", vi.fn(async () => "<think>I will format this.</think>Send the report today.")));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", formattingProvider: "groq-llm", groqApiKey: "groq-key" }));

    expect(await service.formatTranscriptDetailed("uh send the report today")).toEqual({
      text: "Send the report today.",
      formatterUsed: "llm",
      formatterStatus: "ran",
      formatterStatusReason: "Formatted.",
      contentGuardVerdict: { passed: true },
    });
  });

  it("treats a formatter reply that is only reasoning as failed", async () => {
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", vi.fn(async () => "<thinking>no answer yet")));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", formattingProvider: "groq-llm", groqApiKey: "groq-key" }));

    expect(await service.formatTranscriptDetailed("uh send the report today")).toMatchObject({
      text: "send the report today",
      formatterUsed: "none",
      formatterStatus: "failed",
      formatterStatusReason: "The formatter returned an empty reply.",
    });
  });

  it("formats blank-line separated transcript blocks independently", async () => {
    const format = vi.fn(async (text: string) => text === "first block"
      ? "First block."
      : "Second block.");
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", format));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      formattingProvider: "groq-llm",
      groqApiKey: "groq-key",
    }));

    const result = await service.formatTranscriptDetailed("first block\n\nsecond block");

    expect(format).toHaveBeenCalledTimes(2);
    expect(format).toHaveBeenNthCalledWith(1, "first block", expect.anything());
    expect(format).toHaveBeenNthCalledWith(2, "second block", expect.anything());
    expect(result).toEqual({
      text: "First block.\n\nSecond block.",
      formatterUsed: "llm",
      formatterStatus: "ran",
      formatterStatusReason: "Formatted.",
      contentGuardVerdict: { passed: true },
    });
  });

  it("falls back only the multiline block that fails content guard", async () => {
    const format = vi.fn(async (text: string) => text === "alpha beta"
      ? "Alpha beta not."
      : "Gamma delta.");
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", format));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      formattingProvider: "groq-llm",
      groqApiKey: "groq-key",
    }));

    const result = await service.formatTranscriptDetailed("alpha beta\n\ngamma delta");

    expect(format).toHaveBeenCalledTimes(3);
    expect(result).toEqual({
      text: "alpha beta\n\nGamma delta.",
      formatterUsed: "guard-fallback",
      formatterStatus: "rejected",
      formatterStatusReason: "The formatter changed a number or a negation.",
      contentGuardVerdict: { passed: false, missingWords: [] },
      partiallyFormatted: true,
    });
  });

  it("drops a withdrawn sentence across paragraphs before formatting", async () => {
    const format = vi.fn(async (text: string) => text);
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", format));
    const { TranscriptionService } = await import("@main/transcription");

    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      formattingProvider: "groq-llm",
      groqApiKey: "groq-key",
    }));

    const result = await service.formatTranscriptDetailed("I will be late.\n\nScratch that.\n\nI will be on time for the morning team sync.");

    expect(format).toHaveBeenCalledTimes(1);
    expect(format).toHaveBeenCalledWith("I will be on time for the morning team sync.", expect.anything());
    expect(result.text).toBe("I will be on time for the morning team sync.");
  });

  it("retries one transient recovery failure before accepting the provider result", async () => {
    const transcribe = vi.fn()
      .mockRejectedValueOnce(new Error("network timeout"))
      .mockResolvedValueOnce({ rawText: "retry result", formattedText: "retry result", language: "en" } satisfies TranscriptionResult);
    registryState.providers.set("groq", provider("groq", transcribe));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", groqApiKey: "groq-key" }));

    const result = await service.transcribe(clip, { recovery: true });

    expect(result.rawText).toBe("retry result");
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(result.providerAttempts?.map((attempt) => attempt.errorClass)).toEqual(["transient_network", undefined]);
  });

  it("fails over after the bounded recovery retry and records the full attempt sequence", async () => {
    const primary = vi.fn()
      .mockRejectedValueOnce(new Error("503 provider failure"))
      .mockRejectedValueOnce(new Error("503 provider failure"));
    const fallback = vi.fn(async (): Promise<TranscriptionResult> => ({ rawText: "groq rescue", formattedText: "groq rescue", language: "en" }));
    registryState.providers.set("openai", provider("openai", primary));
    registryState.providers.set("groq", provider("groq", fallback));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "openai",
      providerApiKeys: [{ providerId: "openai", key: "openai-key" }],
      groqApiKey: "groq-key",
      failoverEnabled: true,
    }));

    const result = await service.transcribe(clip, { recovery: true });

    expect(result.rawText).toBe("groq rescue");
    expect(primary).toHaveBeenCalledTimes(2);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(result.providerAttempts).toHaveLength(3);
    expect(result.providerAttempts?.map((attempt) => attempt.provider)).toEqual(["openai", "openai", "groq"]);
  });

  it.each([
    "401 Unauthorized",
    "malformed audio payload",
  ] as const)("does not retry permanent recovery error %s", async (message) => {
    const transcribe = vi.fn(async () => { throw new Error(message); });
    registryState.providers.set("groq", provider("groq", transcribe));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", groqApiKey: "groq-key" }));

    await expect(service.transcribe(clip, { recovery: true })).rejects.toThrow(message);
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it("checks cancellation at the local Whisper boundary", async () => {
    const controller = new AbortController();
    controller.abort();
    const { LocalWhisperProvider } = await import("@main/providers/local/whisperCpp");

    await expect(LocalWhisperProvider.transcribe(clip, { signal: controller.signal })).rejects.toThrow("aborted");
  });

  it("delivers cancellation to an in-flight provider and never starts another provider", async () => {
    const controller = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    const transcribe = vi.fn((_clip: AudioClip, options: Parameters<TranscriptionProvider["transcribe"]>[1]) => {
      receivedSignal = options.signal;
      return new Promise<TranscriptionResult>((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      });
    });
    const fallback = vi.fn();
    registryState.providers.set("groq", provider("groq", transcribe));
    registryState.providers.set("openai", provider("openai", fallback));
    const { TranscriptionCancelledError, TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", groqApiKey: "groq-key", failoverEnabled: true, providerApiKeys: [{ providerId: "openai", key: "openai-key" }] }));

    const pending = service.transcribe(clip, { signal: controller.signal, recovery: true });
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledOnce());
    controller.abort();

    await expect(pending).rejects.toBeInstanceOf(TranscriptionCancelledError);
    expect(receivedSignal?.aborted).toBe(true);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("passes one cancellation signal through every long-clip chunk", async () => {
    const signals: AbortSignal[] = [];
    const transcribe = vi.fn(async (_clip: AudioClip, options: Parameters<TranscriptionProvider["transcribe"]>[1]): Promise<TranscriptionResult> => {
      if (options.signal) signals.push(options.signal);
      return { rawText: "chunk", formattedText: "chunk", language: "en" };
    });
    registryState.providers.set("groq", provider("groq", transcribe));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", groqApiKey: "groq-key" }));
    const longClip: AudioClip = { pcmData: new Array(61 * 16_000).fill(0.1), sampleRate: 16_000, durationSeconds: 61, rmsFrames: [] };

    await service.transcribe(longClip, { recovery: true });

    expect(signals.length).toBe(3);
    expect(new Set(signals).size).toBe(1);
  });

  it("passes cancellation through recovery formatting blocks", async () => {
    let receivedSignal: AbortSignal | undefined;
    const controller = new AbortController();
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", vi.fn(async (_text: string, options) => {
      receivedSignal = options.signal;
      return new Promise<string>((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      });
    })));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", formattingProvider: "groq-llm", groqApiKey: "groq-key" }));

    const pending = service.formatTranscriptDetailed("alpha beta", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow("Transcription was cancelled.");
    expect(receivedSignal?.aborted).toBe(true);
  });

  it("lets active dictation preempt background recovery before a provider call", async () => {
    const transcribe = vi.fn();
    registryState.providers.set("groq", provider("groq", transcribe));
    const { RecoveryYieldedError, TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({ ...DEFAULT_SETTINGS, transcriptionProvider: "groq", groqApiKey: "groq-key" }));

    await expect(service.transcribe(clip, { recovery: true, shouldYieldToActiveDictation: () => true })).rejects.toBeInstanceOf(RecoveryYieldedError);
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("clears deadline timers when a cancellation scope is disposed", () => {
    vi.useFakeTimers();
    try {
      const scope = createCancellationScope(undefined, Date.now() + 1000);
      scope.dispose();
      vi.advanceTimersByTime(1000);
      expect(scope.signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("formatter outcome at the transcription seam", () => {
  const rawText = "we ship the release to the production server Tuesday";
  const formattedText = "We ship the release to the production server Tuesday.";

  beforeEach(() => {
    registryState.formattingProviders.set("groq-llm", GroqLlmProvider);
    registryState.formattingProviders.set("anthropic", AnthropicLlmProvider);
    registryState.formattingProviders.set("openrouter", OpenRouterLlmProvider);
    registryState.formattingProviders.set("openai-llm", OpenAILlmProvider);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function serviceFor(formattingProvider: string, withKey = true, customPrompt = "") {
    const { TranscriptionService } = await import("@main/transcription");
    return new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      formattingProvider,
      customPrompt,
      providerApiKeys: withKey ? [{ providerId: formattingProvider, key: "test-key" }] : [],
    }));
  }

  function stubFetch(response: Response): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async () => response);
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { status: 200 });
  }

  it("records a formatter reply as ran and uses it", async () => {
    stubFetch(jsonResponse({ choices: [{ message: { content: formattedText } }] }));

    await expect((await serviceFor("openrouter")).formatTranscriptDetailed(rawText)).resolves.toEqual({
      text: formattedText,
      formatterUsed: "llm",
      formatterStatus: "ran",
      formatterStatusReason: "Formatted.",
      contentGuardVerdict: { passed: true },
    });
  });

  it("keeps OpenRouter's reported cost when the reply has no usable text", async () => {
    for (const costUsd of [0.002, 0, undefined]) {
      stubFetch(jsonResponse({ choices: [{ message: { content: "  " } }], usage: { cost: costUsd } }));

      const result = await OpenRouterLlmProvider.format(rawText, { apiKey: "test-key", fillerWords: [] });

      expect(result).toMatchObject({ status: "failed", text: rawText });
      expect(result.costUsd).toBe(costUsd);
    }
  });

  function sentBody(fetchMock: ReturnType<typeof vi.fn>, callIndex = 0): { model: string; reasoning?: unknown; messages: { role: string; content: string }[] } {
    return JSON.parse(String(fetchMock.mock.calls[callIndex]?.[1]?.body));
  }

  it("turns reasoning off for Haiku and sends the Roman script rule for an English session with Devanagari", async () => {
    const hinglish = "कल सुबह की मीटिंग कैंसल हो गई है, तो please client को email भेज देना।";
    const roman = "Kal subah ki meeting cancel ho gayi hai, toh please client ko email bhej dena.";
    const fetchMock = stubFetch(jsonResponse({ choices: [{ message: { content: roman } }] }));

    const result = await (await serviceFor("openrouter")).formatTranscriptDetailed(hinglish, { language: "en" });

    const body = sentBody(fetchMock);
    expect(body.model).toBe("anthropic/claude-haiku-5.5");
    expect(body.reasoning).toEqual({ enabled: false });
    expect(body.messages[0]?.content).toContain("Script: write every word in Roman letters.");
    expect(result).toMatchObject({ text: roman, formatterUsed: "llm", formatterStatus: "ran" });
  });

  it("sends the one-script-per-sentence rule for auto, and no script rule for English-only text", async () => {
    const fetchMock = stubFetch(jsonResponse({ choices: [{ message: { content: formattedText } }] }));
    const service = await serviceFor("openrouter");

    await service.formatTranscriptDetailed("मी उद्या पुण्याला येतोय, संध्याकाळी भेटू.", { language: "auto" });
    expect(sentBody(fetchMock).messages[0]?.content).toContain("Script: give each sentence one script.");

    fetchMock.mockClear();
    await service.formatTranscriptDetailed(rawText, { language: "auto" });
    expect(sentBody(fetchMock).messages[0]?.content).not.toContain("Script:");
  });

  it("keeps the script rule on the strict retry after the guard rejects a reply", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "Meeting cancel." } }] }))
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "Kal subah ki meeting cancel ho gayi hai." } }] }));
    vi.stubGlobal("fetch", fetchMock);

    await (await serviceFor("groq-llm")).formatTranscriptDetailed("कल सुबह की मीटिंग कैंसल हो गई है", { language: "en" });

    const retrySystemPrompt = sentBody(fetchMock, 1).messages[0]?.content;
    expect(retrySystemPrompt).toMatch(/^You clean up dictated text\. Your previous reply added, reworded, or dropped words/);
    expect(retrySystemPrompt).toContain("Script: write every word in Roman letters.");
  });

  it("leaves reasoning alone for a model that cannot turn it off", async () => {
    const fetchMock = stubFetch(jsonResponse({ choices: [{ message: { content: formattedText } }] }));
    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "groq",
      formattingProvider: "openrouter",
      formattingModel: "openai/gpt-oss-120b",
      providerApiKeys: [{ providerId: "openrouter", key: "test-key" }],
    }));

    await service.formatTranscriptDetailed(rawText);

    expect(sentBody(fetchMock)).not.toHaveProperty("reasoning");
  });

  it.each([
    {
      id: "groq-llm",
      setup: () => vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Groq is down."); })),
      reason: "Groq is down.",
    },
    {
      id: "anthropic",
      setup: () => stubFetch(jsonResponse({ content: [] })),
      reason: "The formatter returned an empty reply.",
    },
    {
      id: "openrouter",
      setup: () => stubFetch(jsonResponse({ choices: [{ message: { content: "   " } }] })),
      reason: "The formatter returned an empty reply.",
    },
    {
      id: "openrouter",
      setup: () => stubFetch(new Response("", { status: 500 })),
      reason: "OpenRouter API request failed with status 500.",
    },
    {
      id: "openai-llm",
      setup: () => stubFetch(jsonResponse({ choices: [{ message: { content: "" } }] })),
      reason: "The formatter returned an empty reply.",
    },
  ])("records a failed $id call as failed, not ran", async ({ id, setup, reason }) => {
    setup();

    await expect((await serviceFor(id)).formatTranscriptDetailed(rawText)).resolves.toEqual({
      text: rawText,
      formatterUsed: "none",
      formatterStatus: "failed",
      formatterStatusReason: reason,
    });
  });

  it("checks a Groq reply only after its reasoning block is removed", async () => {
    const fetchMock = stubFetch(jsonResponse({ choices: [{ message: { content: `<think>Do not send it.</think>${formattedText}` } }] }));

    await expect((await serviceFor("groq-llm")).formatTranscriptDetailed(rawText)).resolves.toMatchObject({
      text: formattedText,
      formatterUsed: "llm",
      formatterStatus: "ran",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("checks an OpenAI reply only after its reasoning block is removed", async () => {
    stubFetch(jsonResponse({ choices: [{ message: { content: `<think>Sure, I'll format this.</think>${formattedText}` } }] }));

    await expect((await serviceFor("openai-llm")).formatTranscriptDetailed(rawText)).resolves.toMatchObject({
      text: formattedText,
      formatterUsed: "llm",
      formatterStatus: "ran",
    });
  });

  it("records a timed-out OpenAI call as failed", async () => {
    const service = await serviceFor("openai-llm");
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
    })));

    const pending = service.formatTranscriptDetailed(rawText);
    await vi.advanceTimersByTimeAsync(20_000);

    await expect(pending).resolves.toEqual({
      text: rawText,
      formatterUsed: "none",
      formatterStatus: "failed",
      formatterStatusReason: "Request timed out.",
    });
  });

  it("records a timed-out OpenRouter call as failed", async () => {
    const service = await serviceFor("openrouter");
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
    })));

    const pending = service.formatTranscriptDetailed(rawText);
    await vi.advanceTimersByTimeAsync(20_000);

    await expect(pending).resolves.toEqual({
      text: rawText,
      formatterUsed: "none",
      formatterStatus: "failed",
      formatterStatusReason: "Request timed out.",
    });
  });

  it("records an OpenRouter reply that stalls while the body is read as failed", async () => {
    const service = await serviceFor("openrouter");
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        init.signal?.addEventListener("abort", () => controller.error(new DOMException("The operation was aborted.", "AbortError")));
      },
    }), { status: 200 }))));

    const pending = service.formatTranscriptDetailed(rawText);
    await vi.advanceTimersByTimeAsync(20_000);

    await expect(pending).resolves.toEqual({
      text: rawText,
      formatterUsed: "none",
      formatterStatus: "failed",
      formatterStatusReason: "Request timed out.",
    });
  });

  it.each(["groq-llm", "openai-llm", "anthropic"])("records a %s reply that stalls while the body is read as failed", async (id) => {
    const service = await serviceFor(id);
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        init.signal?.addEventListener("abort", () => controller.error(new DOMException("The operation was aborted.", "AbortError")));
      },
    }), { status: 200 }))));

    const pending = service.formatTranscriptDetailed(rawText);
    await vi.advanceTimersByTimeAsync(20_000);

    await expect(pending).resolves.toEqual({
      text: rawText,
      formatterUsed: "none",
      formatterStatus: "failed",
      formatterStatusReason: "Request timed out.",
    });
  });

  it("does not record LLM output when one paragraph failed", async () => {
    const service = await serviceFor("openai-llm");
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "We ship it Tuesday." } }] }))
      .mockResolvedValueOnce(new Response("", { status: 500 })));

    await expect(service.formatTranscriptDetailed("we ship it Tuesday\n\nsend the report today")).resolves.toMatchObject({
      formatterUsed: "none",
      formatterStatus: "failed",
    });
  });

  it.each(["groq-llm", "openai-llm", "anthropic", "openrouter"])("sends the custom prompt to %s", async (id) => {
    const customPrompt = "Turn this into bullet points.";
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(id === "anthropic"
      ? { content: [{ type: "text", text: formattedText }] }
      : { choices: [{ message: { content: formattedText } }] }));
    vi.stubGlobal("fetch", fetchMock);

    await (await serviceFor(id, true, customPrompt)).formatTranscriptDetailed(rawText);

    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ body: expect.stringContaining(customPrompt) }));
  });

  it("records an assistant-style OpenAI reply as rejected and keeps the raw text", async () => {
    stubFetch(jsonResponse({ choices: [{ message: { content: `Here's the formatted transcript: ${formattedText}` } }] }));

    await expect((await serviceFor("openai-llm")).formatTranscriptDetailed(rawText)).resolves.toEqual({
      text: rawText,
      formatterUsed: "none",
      formatterStatus: "rejected",
      formatterStatusReason: "The formatter replied like an assistant instead of formatting the transcript.",
    });
  });

  it("records a too-short transcript as skipped without calling the provider", async () => {
    const fetchMock = stubFetch(jsonResponse({ choices: [{ message: { content: "Hi there." } }] }));

    await expect((await serviceFor("openrouter")).formatTranscriptDetailed("hi there")).resolves.toEqual({
      text: "hi there",
      formatterUsed: "none",
      formatterStatus: "skipped",
      formatterStatusReason: "Too few words to format.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("records a missing formatter key as skipped without calling the provider", async () => {
    const fetchMock = stubFetch(jsonResponse({ choices: [{ message: { content: "unused" } }] }));

    await expect((await serviceFor("openrouter", false)).formatTranscriptDetailed(rawText)).resolves.toEqual({
      text: rawText,
      formatterUsed: "none",
      formatterStatus: "skipped",
      formatterStatusReason: "No API key.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips already-clean short transcripts without calling the provider unless customPrompt or literal mode is active", async () => {
    const fetchMock = stubFetch(jsonResponse({ choices: [{ message: { content: "Please send the report today." } }] }));
    const service = await serviceFor("openrouter");

    await expect(service.formatTranscriptDetailed("Please send the report today.")).resolves.toEqual({
      text: "Please send the report today.",
      formatterUsed: "none",
      formatterStatus: "skipped",
      formatterStatusReason: ALREADY_CLEAN_REASON,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await expect((await serviceFor("openrouter", true, "Capitalize nicely.")).formatTranscriptDetailed("Please send the report today.")).resolves.toMatchObject({
      formatterUsed: "llm",
      formatterStatus: "ran",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("formats long single-paragraph transcripts in parallel chunks and reassembles them in order", async () => {
    const sentence1 = `${Array.from({ length: 36 }, (_, i) => `alpha${i + 1}`).join(" ")}.`;
    const sentence2 = `${Array.from({ length: 36 }, (_, i) => `beta${i + 1}`).join(" ")}.`;
    const sentence3 = `${Array.from({ length: 36 }, (_, i) => `gamma${i + 1}`).join(" ")}.`;
    const longTranscript = `${sentence1} ${sentence2} ${sentence3}`;

    let inFlight = 0;
    let peakInFlight = 0;
    const seenInputs: string[] = [];
    const formatMock = vi.fn(async (chunk: string) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      seenInputs.push(chunk);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;
      // Return a list marker on the last chunk to verify "\n" vs " " joining.
      return chunk.startsWith("gamma1") ? `- ${chunk}` : chunk;
    });
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", formatMock));

    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      formattingProvider: "groq-llm",
      groqApiKey: "groq-key",
    }));

    const result = await service.formatTranscriptDetailed(longTranscript);

    expect(formatMock).toHaveBeenCalledTimes(3);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(seenInputs).toEqual([sentence1, sentence2, sentence3]);
    expect(result).toEqual({
      text: `${sentence1} ${sentence2}\n- ${sentence3}`,
      formatterUsed: "llm",
      formatterStatus: "ran",
      formatterStatusReason: "Formatted.",
      contentGuardVerdict: { passed: true },
    });
  });

  it("joins prose after a list chunk with a newline rather than appending onto the last list item", async () => {
    const sentence1 = `${Array.from({ length: 36 }, (_, i) => `alpha${i + 1}`).join(" ")}.`;
    const sentence2 = `${Array.from({ length: 36 }, (_, i) => `beta${i + 1}`).join(" ")}.`;
    const longTranscript = `${sentence1} ${sentence2}`;

    const formatMock = vi.fn(async (chunk: string) => (chunk.startsWith("alpha1") ? `- ${chunk}` : chunk));
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", formatMock));

    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      formattingProvider: "groq-llm",
      groqApiKey: "groq-key",
    }));

    const result = await service.formatTranscriptDetailed(longTranscript);

    expect(result.text).toBe(`- ${sentence1}\n${sentence2}`);
  });

  it("falls back only the rejected chunk in parallel chunking and marks partiallyFormatted", async () => {
    const sentence1 = `${Array.from({ length: 36 }, (_, i) => `alpha${i + 1}`).join(" ")}.`;
    const sentence2 = `${Array.from({ length: 36 }, (_, i) => `beta${i + 1}`).join(" ")}.`;
    const longTranscript = `${sentence1} ${sentence2}`;

    const formatMock = vi.fn(async (chunk: string) => (chunk.startsWith("alpha1") ? "Alpha dropped." : `Formatted: ${chunk}`));
    // Use chunk itself without added words for chunk 2 so it passes the guard cleanly.
    formatMock.mockImplementation(async (chunk: string) => (chunk.startsWith("alpha1") ? "Alpha dropped." : chunk));
    registryState.formattingProviders.set("groq-llm", formattingProvider("groq-llm", formatMock));

    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      formattingProvider: "groq-llm",
      groqApiKey: "groq-key",
    }));

    const result = await service.formatTranscriptDetailed(longTranscript);

    expect(result.formatterUsed).toBe("guard-fallback");
    expect(result.formatterStatus).toBe("rejected");
    expect(result.partiallyFormatted).toBe(true);
    expect(result.text).toBe(`${sentence1} ${sentence2}`);
  });

  it.each(["openrouter", "anthropic", "groq-llm", "openai-llm"] as const)("runs strict retry in TranscriptionService for %s and accepts when retry passes", async (id) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(id === "anthropic"
        ? { content: [{ type: "text", text: "Ship Tuesday." }] }
        : { choices: [{ message: { content: "Ship Tuesday." } }] }))
      .mockResolvedValueOnce(jsonResponse(id === "anthropic"
        ? { content: [{ type: "text", text: formattedText }] }
        : { choices: [{ message: { content: formattedText } }] }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await (await serviceFor(id)).formatTranscriptDetailed(rawText);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      text: formattedText,
      formatterUsed: "llm",
      formatterStatus: "ran",
      formatterStatusReason: "Formatted.",
      contentGuardVerdict: { passed: true },
    });
  });

  it("skips strict retry when remaining deadline is too tight", async () => {
    const formatMock = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return "Short.";
    });
    registryState.formattingProviders.set("openrouter", formattingProvider("openrouter", formatMock));

    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      formattingProvider: "openrouter",
      providerApiKeys: [{ providerId: "openrouter", key: "test-key" }],
    }));

    const result = await service.formatTranscriptDetailed(rawText, { deadlineAt: Date.now() + 120 });

    expect(formatMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      text: rawText,
      formatterUsed: "guard-fallback",
      formatterStatus: "rejected",
    });
  });

  it("prioritizes 401 FORMATTER_KEY_REJECTED_REASON over other errors across concurrent chunks", async () => {
    const sentence1 = `${Array.from({ length: 36 }, (_, i) => `alpha${i + 1}`).join(" ")}.`;
    const sentence2 = `${Array.from({ length: 36 }, (_, i) => `beta${i + 1}`).join(" ")}.`;
    const sentence3 = `${Array.from({ length: 36 }, (_, i) => `gamma${i + 1}`).join(" ")}.`;
    const longTranscript = `${sentence1} ${sentence2} ${sentence3}`;

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      if (body.includes("alpha1")) return new Response("{}", { status: 500 });
      if (body.includes("beta1")) return new Response("{}", { status: 401 });
      return jsonResponse({ choices: [{ message: { content: sentence3 } }] });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await (await serviceFor("groq-llm")).formatTranscriptDetailed(longTranscript);

    expect(result.formatterStatus).toBe("failed");
    expect(result.formatterStatusReason).toBe(FORMATTER_KEY_REJECTED_REASON);
    expect(result.partiallyFormatted).toBe(true);
  });

  it("warms Groq connection when formattingProvider is groq-llm even if STT is openrouter", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { TranscriptionService } = await import("@main/transcription");
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      transcriptionProvider: "openrouter",
      formattingProvider: "groq-llm",
    }));

    service.warmUp();

    expect(fetchMock).toHaveBeenCalledWith("https://api.groq.com/openai/v1/models", expect.objectContaining({ method: "HEAD" }));
    expect(fetchMock).toHaveBeenCalledWith("https://openrouter.ai/api/v1/models", expect.objectContaining({ method: "HEAD" }));
  });
});
