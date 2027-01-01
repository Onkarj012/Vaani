import { captureSessionSettings, restoreSessionSettings, type SessionSettingsSnapshot } from "@shared/sessionSettings";
import type { DictationContentGuardVerdict, DictationFormatterStatus, DictationFormatterUsed, ProviderAttemptTrace, Settings, AudioClip, TranscriptionResult } from "@shared/types";
import type { RecoveryErrorClass } from "@shared/recovery";
import { getProviderRegistry } from "./providers";
import { defaultModelFor } from "@shared/modelList";
import { KNOWN_PROVIDERS } from "@shared/defaults";
import type { FormattingProvider, TranscriptionProvider } from "./providers/types";
import { formatterErrorReason } from "./providers/types";
import { ALREADY_CLEAN_REASON, buildFormattingPrompt, EMPTY_REPLY_REASON, NO_API_KEY_REASON, NO_PROVIDER_REASON, OFFLINE_REASON, FORMATTER_KEY_REJECTED_REASON } from "./providers/formatting-constants";
import { CredentialsStore } from "./store/credentials";
import { debug, warn } from "@main/log";
import { judgeFormatterReply, stripReasoningBlocks } from "@shared/contentGuard";
import { dropScratchedSentences } from "@shared/scratchThat";
import { createCancellationScope, isAbortError, RequestTimeoutError, throwIfAborted } from "@main/cancellation";
import { formatterDropWords, removeSpeechNoise } from "./text/cleanup";
import { splitForFormatting } from "./text/formatChunks";
import { isAlreadyClean } from "./text/formatSkip";
import { warmOpenRouterConnection } from "./providers/openrouter/client";
import { warmGroqConnection } from "./providers/groq/groqStt";

export const MAX_SINGLE_STT_CLIP_SECONDS = 30;
const STT_CHUNK_OVERLAP_SECONDS = 2;
const TRANSCRIPTION_BASE_TIMEOUT_MS = 30_000;
const TRANSCRIPTION_PER_ADDITIONAL_CHUNK_TIMEOUT_MS = 10_000;
export const MAX_TRANSCRIPTION_TIMEOUT_MS = 300_000;
const LOW_LOGPROB_THRESHOLD = -1.2;
// Time kept back from the deadline so a fallback provider still gets to run.
const FALLBACK_RESERVE_MS = 10_000;

const STRONGER_STT_MODELS: Record<string, string> = {
  groq: "whisper-large-v3",
};
// Languages where the stronger model is the first choice, not only the low-confidence retry.
const STRONGER_FIRST_LANGUAGES = new Set(["hi", "mr"]);
// Hard cap on STT requests per dictation across the whole chain. Recovery keeps its own rules.
const MAX_DICTATION_STT_REQUESTS = 2;
// After a live timeout, a provider is tried last for this long. Only the order changes; it is still tried.
const STT_STALL_COOLDOWN_MS = 120_000;
const STT_FALLBACKS: Record<string, string[]> = {
  groq: ["openrouter"],
  openrouter: ["groq"],
};

export interface TranscriptionAttempt {
  clip: AudioClip;
  model: string;
}

export interface FormattingOptions {
  signal?: AbortSignal;
  deadlineAt?: number;
  sessionSettings?: SessionSettingsSnapshot;
  /** Dictation language after any app profile override. Picks the cleanup script rule. */
  language?: string;
}

export interface TranscribeOptions {
  sessionSettings?: SessionSettingsSnapshot;
  speechContext?: { trimmedDurationSeconds: number; speechGatePassed: boolean };
  languageOverride?: string;
  providerOverride?: string;
  rejectResult?: (result: TranscriptionResult) => boolean;
  retryClip?: AudioClip;
  deadlineAt?: number;
  signal?: AbortSignal;
  recovery?: boolean;
  shouldYieldToActiveDictation?: () => boolean;
}

export function getTranscriptionTimeoutMs(clip: AudioClip): number {
  const chunkSize = Math.max(1, Math.floor(clip.sampleRate * MAX_SINGLE_STT_CLIP_SECONDS));
  const overlap = Math.max(0, Math.min(chunkSize - 1, Math.floor(clip.sampleRate * STT_CHUNK_OVERLAP_SECONDS)));
  const step = Math.max(1, chunkSize - overlap);
  let expectedChunkCount = 0;
  for (let start = 0; start < clip.pcmData.length; start += step) {
    expectedChunkCount += 1;
    if (snapChunkEndToSilence(clip, start, Math.min(clip.pcmData.length, start + chunkSize)) >= clip.pcmData.length) break;
  }
  expectedChunkCount = Math.max(1, expectedChunkCount);
  return Math.min(
    MAX_TRANSCRIPTION_TIMEOUT_MS,
    TRANSCRIPTION_BASE_TIMEOUT_MS + (expectedChunkCount - 1) * TRANSCRIPTION_PER_ADDITIONAL_CHUNK_TIMEOUT_MS,
  );
}

export class TranscriptionDeadlineExceededError extends Error {
  readonly providerAttempts: ProviderAttemptTrace[];

  constructor(providerAttempts: ProviderAttemptTrace[] = []) {
    super("Transcription deadline exceeded.");
    this.name = "TranscriptionDeadlineExceededError";
    this.providerAttempts = providerAttempts;
  }
}

export class TranscriptionCancelledError extends Error {
  readonly providerAttempts: ProviderAttemptTrace[];

  constructor(providerAttempts: ProviderAttemptTrace[] = []) {
    super("Transcription was cancelled.");
    this.name = "TranscriptionCancelledError";
    this.providerAttempts = providerAttempts;
  }
}

export class RecoveryYieldedError extends Error {
  constructor() {
    super("Background recovery yielded to active dictation.");
    this.name = "RecoveryYieldedError";
  }
}

export class TranscriptionChainError extends Error {
  readonly providerAttempts: ProviderAttemptTrace[];
  readonly errorClass: RecoveryErrorClass;

  constructor(message: string, providerAttempts: ProviderAttemptTrace[], errorClass: RecoveryErrorClass = "transcription_error") {
    super(message);
    this.name = "TranscriptionChainError";
    this.providerAttempts = providerAttempts;
    this.errorClass = errorClass;
  }
}

function throwIfTranscriptionDeadlineExceeded(deadlineAt?: number, signal?: AbortSignal): void {
  if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
    throw new TranscriptionDeadlineExceededError();
  }
  throwIfAborted(signal);
}

// Deadline for a provider that has a fallback after it. Keeps FALLBACK_RESERVE_MS, but never less than half the time left.
function reserveFallbackDeadline(deadlineAt: number | undefined): number | undefined {
  if (deadlineAt === undefined) return undefined;
  const now = Date.now();
  return Math.max(deadlineAt - FALLBACK_RESERVE_MS, now + (deadlineAt - now) / 2);
}

export interface FormatTranscriptTraceResult {
  text: string;
  formatterUsed: DictationFormatterUsed;
  formatterStatus?: DictationFormatterStatus;
  formatterStatusReason?: string;
  contentGuardVerdict?: DictationContentGuardVerdict;
  // True when some paragraphs kept formatter output but the result as a whole did not count as formatted.
  partiallyFormatted?: boolean;
}

// Result for a formatter call that did not run, so the text stays as it was.
// Text used when the cleanup model's result is not: speech noise removed by fixed rules, or literal when cleanup is off.
function fallbackText(rawText: string, settings: Pick<Settings, "cleanupEnabled">): string {
  return settings.cleanupEnabled ? removeSpeechNoise(rawText) : rawText;
}

function skippedFormat(text: string, reason: string): FormatTranscriptTraceResult {
  return { text, formatterUsed: "none", formatterStatus: "skipped", formatterStatusReason: reason };
}

export class TranscriptionService {
  // Provider id to the time its cooldown ends. In memory only, so a restart clears it.
  private readonly stalledUntil = new Map<string, number>();

  constructor(
    private readonly settingsProvider: () => Settings,
    private readonly credentials?: CredentialsStore
  ) {}

  // Opens the Groq or OpenRouter connection while the recording tail drains, when either stage will use it.
  warmUp(): void {
    const settings = this.settingsProvider();
    if (settings.offlineMode === "always-offline") return;
    if (settings.transcriptionProvider === "groq" || settings.formattingProvider === "groq-llm") warmGroqConnection();
    if (settings.transcriptionProvider === "openrouter" || settings.formattingProvider === "openrouter") warmOpenRouterConnection();
  }

  async transcribe(clip: AudioClip, options?: TranscribeOptions): Promise<TranscriptionResult> {
    const scope = createCancellationScope(options?.signal, options?.deadlineAt);
    try {
      const settings = restoreSessionSettings(options?.sessionSettings ?? captureSessionSettings(this.settingsProvider()));
      const registry = getProviderRegistry();
      const primaryId = options?.providerOverride || settings.transcriptionProvider || "groq";
      if (options?.recovery && (primaryId === "local-whisper" || settings.offlineMode === "always-offline") &&
          settings.localWhisperModel !== this.settingsProvider().localWhisperModel) {
        throw new Error(`Restore local model "${settings.localWhisperModel}" to retry this session, or start a new dictation.`);
      }
      const speechContextPrompt = buildSpeechContextPrompt(settings, options?.speechContext);
      // Hints go on every clip, short ones included. The Groq prompt still needs a passed speech gate.
      const vocabularyHints = buildVocabularyTerms(settings);
      const { chain: configuredChain, skipReasons } = await this.buildSttChain(settings, primaryId, registry);
      if (configuredChain.length === 0) throw new Error(messageForEmptyChain(settings, primaryId, skipReasons.has(primaryId)));
      // Live dictation with failover on tries a stalled provider last. Recovery and failover-off keep the configured order.
      const stallsApply = !options?.recovery && settings.failoverEnabled;
      const chain = stallsApply ? this.withStalledProvidersLast(configuredChain) : configuredChain;
      const [firstConfigured] = configuredChain;
      const [firstRun] = chain;
      const stallReason = firstConfigured && firstRun && firstRun.id !== firstConfigured.id
        ? `${providerName(firstConfigured.id)} timed out in the last two minutes, so ${providerName(firstRun.id)} runs first.`
        : undefined;

      debug("transcription", `Chain: ${chain.map(c => c.id).join(" → ")}`);
      const language = options?.languageOverride ?? settings.language;
      let lastError: Error = new Error("All transcription providers failed.");
      let lastRejectedResult: TranscriptionResult | null = null;
      const providerAttempts: ProviderAttemptTrace[] = [];
      let sttRequestCount = 0;
      providerLoop: for (let providerIndex = 0; providerIndex < chain.length; providerIndex += 1) {
        const { id, provider, apiKey } = chain[providerIndex]!;
        const clips = options?.retryClip ? [clip, options.retryClip] : [clip];
        const attempts = buildTranscriptionAttempts(id, provider.models, clips, settings.transcriptionModel, language);
        // Recovery gets one attempt. A live dictation with a fallback left also gets one, so the second request goes to the fallback.
        if (options?.recovery || providerIndex < chain.length - 1) {
          const firstAttempt = attempts[0];
          attempts.splice(0, attempts.length, ...(firstAttempt ? [firstAttempt] : []));
        }
        // Why this provider runs: the primary was skipped, or the previous provider failed or was rejected.
        const providerFallbackReason = providerIndex === 0
          ? (id === primaryId ? undefined : (skipReasons.get(primaryId) ?? stallReason))
          : (providerAttempts[providerAttempts.length - 1]?.error ?? "The previous provider returned a suspicious transcript.");
        const providerDeadlineAt = providerIndex < chain.length - 1 ? reserveFallbackDeadline(options?.deadlineAt) : options?.deadlineAt;
        for (let attemptIndex = 0; attemptIndex < attempts.length; attemptIndex += 1) {
          if (options?.shouldYieldToActiveDictation?.()) throw new RecoveryYieldedError();
          if (!options?.recovery && sttRequestCount >= MAX_DICTATION_STT_REQUESTS) break providerLoop;
          sttRequestCount += 1;
          const attempt = attempts[attemptIndex]!;
          const startedAt = Date.now();
          const startedAtIso = new Date(startedAt).toISOString();
          const model = id === "local-whisper" ? settings.localWhisperModel : attempt.model || undefined;
          // Fields every attempt record shares. The fallback reason belongs to the provider's first attempt only.
          const traceFields = {
            model: model ?? (defaultModelFor("transcription", id) || undefined),
            fallbackReason: attemptIndex === 0 ? providerFallbackReason : undefined,
          };
          const providerScope = createCancellationScope(scope.signal, providerDeadlineAt);
          try {
            if (options?.deadlineAt !== undefined && Date.now() >= options.deadlineAt) {
              throw new TranscriptionDeadlineExceededError();
            }
            const result = await transcribePossiblyChunked(provider, attempt.clip, {
              apiKey,
              language,
              model,
              prompt: speechContextPrompt,
              vocabularyHints,
              temperature: 0,
              signal: providerScope.signal,
              recovery: options?.recovery,
            }, options?.deadlineAt, providerScope.signal, options?.shouldYieldToActiveDictation, () => {
              const current = this.settingsProvider();
              if (options?.recovery && ((id !== "local-whisper" && current.offlineMode === "always-offline") ||
                  (id === "local-whisper" && current.localWhisperModel !== settings.localWhisperModel))) {
                throw new TranscriptionCancelledError();
              }
            });
            throwIfTranscriptionDeadlineExceeded(options?.deadlineAt, scope.signal);
            if (!options?.recovery) this.stalledUntil.delete(id);
            const quality = {
              ...result.quality,
              provider: result.quality?.provider ?? id,
              attemptCount: providerAttempts.length + 1,
              supportsConfidence: result.quality?.supportsConfidence ?? false,
              transcriptLength: result.rawText.length,
            };
            const withQuality: TranscriptionResult = { ...result, quality };
            providerAttempts.push({
              ...traceFields,
              provider: id,
              success: true,
              attempt: providerAttempts.length + 1,
              latencyMs: Date.now() - startedAt,
              quality,
              outcome: "succeeded",
              startedAt: startedAtIso,
              completedAt: new Date().toISOString(),
              deadlineAt: options?.deadlineAt ? new Date(options.deadlineAt).toISOString() : null,
            });
            const lowConfidence = quality.avgLogprob != null && quality.avgLogprob < LOW_LOGPROB_THRESHOLD;
            if (options?.rejectResult?.(withQuality) || lowConfidence) {
              lastRejectedResult = withQuality;
              if (attemptIndex < attempts.length - 1) {
                warn("transcription", `Provider "${id}" returned a low-confidence transcript; retrying transcription`);
                continue;
              }
              if (settings.failoverEnabled && providerIndex < chain.length - 1) {
                warn("transcription", `Provider "${id}" returned suspicious transcript; trying next provider`);
                break;
              }
            }
            return { ...withQuality, quality: { ...quality, attemptCount: providerAttempts.length }, providerAttempts };
          } catch (error) {
            // The provider's own deadline fired, so this is a timeout the chain can fall back from.
            const providerTimedOut = providerScope.signal.aborted && !scope.signal.aborted;
            const deadlineExceeded = options?.deadlineAt !== undefined && Date.now() >= options.deadlineAt;
            if (deadlineExceeded || error instanceof TranscriptionDeadlineExceededError) {
              providerAttempts.push({ ...traceFields, provider: id, success: false, attempt: providerAttempts.length + 1, latencyMs: Date.now() - startedAt, error: "Transcription deadline exceeded.", outcome: "cancelled", errorClass: "timeout", startedAt: startedAtIso, completedAt: new Date().toISOString(), deadlineAt: options?.deadlineAt ? new Date(options.deadlineAt).toISOString() : null });
              throw new TranscriptionDeadlineExceededError(providerAttempts);
            }
            if (scope.signal.aborted || (!providerTimedOut && (error instanceof TranscriptionCancelledError || isAbortError(error)))) {
              providerAttempts.push({ ...traceFields, provider: id, success: false, attempt: providerAttempts.length + 1, latencyMs: Date.now() - startedAt, error: "Transcription was cancelled.", outcome: "cancelled", errorClass: "aborted", startedAt: startedAtIso, completedAt: new Date().toISOString(), deadlineAt: options?.deadlineAt ? new Date(options.deadlineAt).toISOString() : null });
              throw new TranscriptionCancelledError(providerAttempts);
            }
            lastError = providerTimedOut ? new Error("Request timed out.") : error instanceof Error ? error : new Error(String(error));
            const failure = providerTimedOut ? { class: "timeout" as const, retryable: false, permanent: false } : classifyTranscriptionError(error);
            providerAttempts.push({ ...traceFields, provider: id, success: false, attempt: providerAttempts.length + 1, latencyMs: Date.now() - startedAt, error: lastError.message, outcome: "failed", errorClass: failure.class, startedAt: startedAtIso, completedAt: new Date().toISOString(), deadlineAt: options?.deadlineAt ? new Date(options.deadlineAt).toISOString() : null });
            warn("transcription", `Provider "${id}" failed: ${lastError.message}`);
            const stalled = providerTimedOut || error instanceof RequestTimeoutError;
            if (stalled && stallsApply && providerIndex < chain.length - 1 && id !== "local-whisper") {
              this.stalledUntil.set(id, Date.now() + STT_STALL_COOLDOWN_MS);
            }
            if (options?.recovery) {
              if (failure.permanent) throw new TranscriptionChainError(lastError.message, providerAttempts, failure.class);
              if (failure.retryable && attemptIndex === 0) {
                attempts.push(attempt);
                continue;
              }
            } else if (isAuthError(error) && id !== "openrouter" && id !== "groq") {
              // A rejected Groq or OpenRouter key falls back to the other, so a revoked key does not stop dictation.
              throw new TranscriptionChainError(lastError.message, providerAttempts, failure.class);
            }
            if (!settings.failoverEnabled || chain.length === 1) {
              throw new TranscriptionChainError(lastError.message, providerAttempts, failure.class);
            }
            break;
          } finally {
            providerScope.dispose();
          }
        }
      }

      if (lastRejectedResult) return { ...lastRejectedResult, providerAttempts };
      // Every provider failed. The chain error carries each attempt so the trace shows all of them, not only the last.
      throw new TranscriptionChainError(lastError.message, providerAttempts, providerAttempts[providerAttempts.length - 1]?.errorClass ?? "transcription_error");
    } finally {
      scope.dispose();
    }
  }

  // Moves cooling providers to the end. Their relative order is kept, and none are removed.
  private withStalledProvidersLast<T extends { id: string }>(chain: T[]): T[] {
    const now = Date.now();
    const isCooling = (entry: T) => (this.stalledUntil.get(entry.id) ?? 0) > now;
    return [...chain.filter((entry) => !isCooling(entry)), ...chain.filter(isCooling)];
  }

  private async buildSttChain(
    settings: Settings,
    primaryId: string,
    registry: ReturnType<typeof getProviderRegistry>
  ): Promise<{ chain: { id: string; provider: TranscriptionProvider; apiKey: string }[]; skipReasons: Map<string, string> }> {
    const chain: { id: string; provider: TranscriptionProvider; apiKey: string }[] = [];
    const skipReasons = new Map<string, string>();
    const offlineMode = settings.offlineMode ?? "auto";

    const tryAdd = async (id: string) => {
      if (chain.some(e => e.id === id)) return;
      if (offlineMode === "always-offline" && id !== "local-whisper") return;
      if (offlineMode === "always-online" && id === "local-whisper") return;
      const provider = registry.getTranscription(id);
      if (!provider) {
        return;
      }
      const apiKey = await this.resolveApiKey(this.settingsProvider(), id);
      if (provider.requiresApiKey && !apiKey) {
        skipReasons.set(id, `No API key saved for "${id}".`);
        return;
      }
      if (id === "local-whisper" && !(await provider.isAvailable())) return;
      chain.push({ id, provider, apiKey: apiKey ?? "" });
    };

    if (offlineMode === "always-offline") {
      await tryAdd("local-whisper");
      return { chain, skipReasons };
    }

    await tryAdd(primaryId);

    if (settings.failoverEnabled) {
      // Groq and OpenRouter fall back only to each other. Other primaries keep the older chain.
      const fallbackIds = STT_FALLBACKS[primaryId] ?? ["groq", "openai", "deepgram"];
      for (const fallbackId of fallbackIds) {
        if (fallbackId !== primaryId) await tryAdd(fallbackId);
      }
    }

    return { chain, skipReasons };
  }

  async formatTranscript(rawText: string, options?: FormattingOptions): Promise<string> {
    return (await this.formatTranscriptDetailed(rawText, options)).text;
  }

  async formatTranscriptDetailed(rawText: string, options?: FormattingOptions): Promise<FormatTranscriptTraceResult> {
    const scope = createCancellationScope(options?.signal, options?.deadlineAt);
    const settings = restoreSessionSettings(options?.sessionSettings ?? captureSessionSettings(this.settingsProvider()));
    const fallback = fallbackText(rawText, settings);
    try {
      // Offline policy covers the entire pipeline, including LLM formatting.
      // The current formatting registry contains remote providers only.
      if (settings.offlineMode === "always-offline" || this.settingsProvider().offlineMode === "always-offline") {
        throwIfTranscriptionDeadlineExceeded(options?.deadlineAt, scope.signal);
        return skippedFormat(fallback, OFFLINE_REASON);
      }
      const registry = getProviderRegistry();
      const llmId = settings.formattingProvider || "groq-llm";
      const provider = registry.getFormatting(llmId);
      if (!provider) return skippedFormat(fallback, NO_PROVIDER_REASON);
      const configuredApiKey = configuredApiKeyFor(this.settingsProvider(), llmId);
      const apiKey = configuredApiKey ?? (this.credentials ? await this.resolveApiKey(this.settingsProvider(), llmId) : null);
      if (provider.requiresApiKey && !apiKey) return skippedFormat(fallback, NO_API_KEY_REASON);
      throwIfTranscriptionDeadlineExceeded(options?.deadlineAt, scope.signal);
      const result = await this.formatTranscriptBlocks(rawText, provider, apiKey ?? "", settings, options?.language ?? settings.language, scope.signal, options?.deadlineAt);
      throwIfTranscriptionDeadlineExceeded(options?.deadlineAt, scope.signal);
      return result;
    } catch (error) {
      if (options?.deadlineAt !== undefined && Date.now() >= options.deadlineAt) throw new TranscriptionDeadlineExceededError();
      if (scope.signal.aborted || isAbortError(error)) throw new TranscriptionCancelledError();
      return { text: fallback, formatterUsed: "none", formatterStatus: "failed", formatterStatusReason: formatterErrorReason(error) };
    } finally {
      scope.dispose();
    }
  }

  private async formatTranscriptBlocks(
    rawText: string,
    provider: FormattingProvider,
    apiKey: string,
    settings: Settings,
    language: string,
    signal: AbortSignal,
    deadlineAt?: number,
  ): Promise<FormatTranscriptTraceResult> {
    // Withdrawn sentences go first, so a "Scratch that." in its own paragraph still drops the sentence before it.
    const spoken = settings.cleanupEnabled ? dropScratchedSentences(rawText) : rawText;
    if (
      settings.cleanupEnabled
      && !settings.customPrompt?.trim()
      && !hasParagraphBreak(spoken)
      && isAlreadyClean(spoken, formatterDropWords(settings))
    ) {
      return skippedFormat(fallbackText(spoken, settings), ALREADY_CLEAN_REASON);
    }

    if (!hasParagraphBreak(spoken)) {
      const chunks = splitForFormatting(spoken);
      if (chunks.length === 1) {
        return this.formatTranscriptBlock(chunks[0]!, provider, apiKey, settings, language, signal, deadlineAt);
      }
      throwIfAborted(signal);
      const chunkResults = await Promise.all(
        chunks.map((chunk) => this.formatTranscriptBlock(chunk, provider, apiKey, settings, language, signal, deadlineAt)),
      );
      return aggregateFormatResults(joinFormattedChunks(chunkResults.map((result) => result.text)), chunkResults);
    }

    const parts = splitParagraphParts(spoken);
    const formattedParts: string[] = [];
    const blockResults: FormatTranscriptTraceResult[] = [];
    let keyRejected = false;

    for (const part of parts) {
      if (part.type === "separator") {
        formattedParts.push(part.value);
        continue;
      }

      const text = part.value.trim();
      if (!text) continue;
      // A rejected key fails every later paragraph too, so keep the rest unformatted instead of waiting on them.
      if (keyRejected) { formattedParts.push(fallbackText(text, settings)); continue; }
      throwIfAborted(signal);
      const chunks = splitForFormatting(text);
      const chunkResults = await Promise.all(
        chunks.map((chunk) => this.formatTranscriptBlock(chunk, provider, apiKey, settings, language, signal, deadlineAt)),
      );
      if (chunkResults.some((result) => result.formatterStatusReason === FORMATTER_KEY_REJECTED_REASON)) {
        keyRejected = true;
      }
      blockResults.push(...chunkResults);
      formattedParts.push(joinFormattedChunks(chunkResults.map((result) => result.text)));
    }

    return aggregateFormatResults(formattedParts.join("").trim(), blockResults);
  }

  private async formatTranscriptBlock(
    rawText: string,
    provider: FormattingProvider,
    apiKey: string,
    settings: Settings,
    language: string,
    signal: AbortSignal,
    deadlineAt?: number,
  ): Promise<FormatTranscriptTraceResult> {
    if (signal.aborted) throw new TranscriptionCancelledError();
    const fallback = fallbackText(rawText, settings);
    if (this.settingsProvider().offlineMode === "always-offline") return skippedFormat(fallback, OFFLINE_REASON);
    const fillerWords = formatterDropWords(settings);
    const literal = !settings.cleanupEnabled;
    const systemPrompt = buildFormattingPrompt({ customPrompt: settings.customPrompt, literal, language, text: rawText, fillerWords });
    const strictPrompt = buildFormattingPrompt({ strict: true, literal, language, text: rawText, fillerWords });
    const formatOptions = {
      apiKey,
      model: settings.formattingModel,
      systemPrompt,
      strictSystemPrompt: strictPrompt,
      signal,
      fillerWords,
      literal,
    };

    const firstStartedAt = Date.now();
    const result = await provider.format(rawText, formatOptions);
    if (result.status !== "ran") {
      return { text: fallback, formatterUsed: "none", formatterStatus: result.status, formatterStatusReason: result.reason };
    }
    const formatted = stripReasoningBlocks(result.text);
    if (!formatted) {
      return { text: fallback, formatterUsed: "none", formatterStatus: "failed", formatterStatusReason: EMPTY_REPLY_REASON };
    }
    const { rejection, dropped } = judgeFormatterReply(rawText, formatted, fillerWords, { speechNoise: !literal });
    if (!rejection) {
      return {
        text: formatted,
        formatterUsed: "llm",
        formatterStatus: "ran",
        formatterStatusReason: result.reason,
        contentGuardVerdict: { passed: true },
      };
    }

    const firstCallMs = Date.now() - firstStartedAt;
    if ((deadlineAt === undefined || deadlineAt - Date.now() > firstCallMs + 150) && !signal.aborted) {
      debug("transcription", "Content guard rejected LLM output — retrying once with strict prompt");
      const retryResult = await provider.format(rawText, { ...formatOptions, systemPrompt: strictPrompt });
      if (retryResult.status !== "ran") {
        return { text: fallback, formatterUsed: "none", formatterStatus: retryResult.status, formatterStatusReason: retryResult.reason };
      }
      const retryFormatted = stripReasoningBlocks(retryResult.text);
      if (!retryFormatted) {
        return { text: fallback, formatterUsed: "none", formatterStatus: "failed", formatterStatusReason: EMPTY_REPLY_REASON };
      }
      const retryVerdict = judgeFormatterReply(rawText, retryFormatted, fillerWords, { speechNoise: !literal });
      if (!retryVerdict.rejection) {
        return {
          text: retryFormatted,
          formatterUsed: "llm",
          formatterStatus: "ran",
          formatterStatusReason: retryResult.reason,
          contentGuardVerdict: { passed: true },
        };
      }
      debug("transcription", "Content guard rejected strict retry output — falling back to raw transcript cleanup");
      return {
        text: fallback,
        formatterUsed: "guard-fallback",
        formatterStatus: "rejected",
        formatterStatusReason: retryVerdict.rejection,
        contentGuardVerdict: { passed: false, missingWords: retryVerdict.dropped },
      };
    }

    debug("transcription", "Content guard rejected LLM output — falling back to raw transcript cleanup");
    return {
      text: fallback,
      formatterUsed: "guard-fallback",
      formatterStatus: "rejected",
      formatterStatusReason: rejection,
      contentGuardVerdict: { passed: false, missingWords: dropped },
    };
  }

  private async resolveApiKey(settings: Settings, providerId: string): Promise<string | null> {
    const candidateIds = providerId === "groq-llm" ? ["groq-llm", "groq"] : [providerId];

    if (this.credentials) {
      for (const id of candidateIds) {
        const key = await this.credentials.get(id);
        if (key) return key;
      }
    }

    if ((providerId === "groq" || providerId === "groq-llm") && settings.groqApiKey) {
      return settings.groqApiKey;
    }

    const pk = settings.providerApiKeys?.find(p => p.providerId === providerId);
    if (pk?.key) return pk.key;

    return null;
  }
}

async function transcribePossiblyChunked(
  provider: TranscriptionProvider,
  clip: AudioClip,
  options: Parameters<TranscriptionProvider["transcribe"]>[1],
  deadlineAt?: number,
  signal?: AbortSignal,
  shouldYieldToActiveDictation?: () => boolean,
  beforeProviderCall?: () => void,
): Promise<TranscriptionResult> {
  // Live attempts upload the whole recording so chunking cannot exceed the two-request cap.
  if (!options.recovery || clip.durationSeconds <= MAX_SINGLE_STT_CLIP_SECONDS) {
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
      throw new TranscriptionDeadlineExceededError();
    }
    throwIfTranscriptionDeadlineExceeded(deadlineAt, signal);
    beforeProviderCall?.();
    const pending = provider.transcribe(clip, options);
    if (signal?.aborted) {
      void pending.catch(() => undefined);
      throw new TranscriptionCancelledError();
    }
    return pending;
  }

  const chunks = splitAudioClip(clip, MAX_SINGLE_STT_CLIP_SECONDS, STT_CHUNK_OVERLAP_SECONDS);
  debug("transcription", `Chunking long clip for STT: ${clip.durationSeconds.toFixed(2)}s into ${chunks.length} chunks`);
  const results: TranscriptionResult[] = [];
  for (const [index, chunk] of chunks.entries()) {
    if (shouldYieldToActiveDictation?.()) throw new RecoveryYieldedError();
    throwIfTranscriptionDeadlineExceeded(deadlineAt, signal);
    debug("transcription", `Transcribing chunk ${index + 1}/${chunks.length}: ${chunk.durationSeconds.toFixed(2)}s`);
    beforeProviderCall?.();
    results.push(await provider.transcribe(chunk, options));
  }

  return mergeChunkedTranscriptionResults(results, chunks);
}

// The first attempt's model, then a retry with the stronger model when the provider has one.
export function buildTranscriptionAttempts(
  providerId: string,
  providerModels: TranscriptionProvider["models"],
  clips: AudioClip[],
  configuredModel: string,
  language?: string,
): TranscriptionAttempt[] {
  const strongerModel = STRONGER_STT_MODELS[providerId];
  const configured = providerModels.some((candidate) => candidate.id === configuredModel) ? configuredModel : "";
  const model = strongerModel && STRONGER_FIRST_LANGUAGES.has(language ?? "") ? strongerModel : configured;
  const attempts = clips.map((clip) => ({ clip, model }));
  if (strongerModel && model !== strongerModel) {
    const firstClip = clips[0];
    if (firstClip) attempts.push({ clip: firstClip, model: strongerModel });
  }
  return attempts;
}

export function splitAudioClip(clip: AudioClip, maxDurationSeconds: number, overlapSeconds: number): AudioClip[] {
  const samplesPerChunk = Math.max(1, Math.floor(clip.sampleRate * maxDurationSeconds));
  const overlapSamples = Math.max(0, Math.min(samplesPerChunk - 1, Math.floor(clip.sampleRate * overlapSeconds)));
  const stepSamples = Math.max(1, samplesPerChunk - overlapSamples);
  const chunks: AudioClip[] = [];
  for (let start = 0; start < clip.pcmData.length; start += stepSamples) {
    const nominalEnd = Math.min(clip.pcmData.length, start + samplesPerChunk);
    const end = snapChunkEndToSilence(clip, start, nominalEnd);
    const pcmData = clip.pcmData.slice(start, end);
    chunks.push({
      pcmData,
      sampleRate: clip.sampleRate,
      durationSeconds: pcmData.length / clip.sampleRate,
      rmsFrames: sliceRmsFramesForSamples(clip, start, end),
    });
    if (end >= clip.pcmData.length) break;
  }
  return chunks.length > 0 ? chunks : [clip];
}

function snapChunkEndToSilence(clip: AudioClip, start: number, nominalEnd: number): number {
  if (clip.rmsFrames.length === 0 || nominalEnd >= clip.pcmData.length) return nominalEnd;

  const windowSamples = Math.floor(clip.sampleRate * 2);
  const windowStart = Math.max(start + 1, nominalEnd - windowSamples);
  const windowEnd = Math.min(clip.pcmData.length, nominalEnd + windowSamples);
  const framesPerSample = clip.rmsFrames.length / clip.pcmData.length;
  const firstFrame = Math.max(0, Math.floor(windowStart * framesPerSample));
  const lastFrame = Math.min(clip.rmsFrames.length - 1, Math.ceil(windowEnd * framesPerSample) - 1);
  if (firstFrame > lastFrame) return nominalEnd;

  let minimumFrame = firstFrame;
  for (let frame = firstFrame + 1; frame <= lastFrame; frame += 1) {
    if (clip.rmsFrames[frame]! < clip.rmsFrames[minimumFrame]!) minimumFrame = frame;
  }

  const snappedEnd = Math.round((minimumFrame + 0.5) / framesPerSample);
  return snappedEnd > start ? Math.min(snappedEnd, clip.pcmData.length) : nominalEnd;
}

function sliceRmsFramesForSamples(clip: AudioClip, startSample: number, endSample: number): number[] {
  if (clip.rmsFrames.length === 0 || clip.pcmData.length === 0) return [];
  const framesPerSample = clip.rmsFrames.length / clip.pcmData.length;
  const startFrame = Math.max(0, Math.floor(startSample * framesPerSample));
  const endFrame = Math.min(clip.rmsFrames.length, Math.ceil(endSample * framesPerSample));
  return clip.rmsFrames.slice(startFrame, endFrame);
}

function mergeChunkedTranscriptionResults(results: TranscriptionResult[], chunks: AudioClip[]): TranscriptionResult {
  const first = results[0];
  if (!first) {
    return { rawText: "", formattedText: "", language: null };
  }

  const rawText = mergeTranscriptParts(results.map(result => result.rawText));
  const qualities = results.map(result => result.quality).filter((quality): quality is NonNullable<TranscriptionResult["quality"]> => !!quality);
  const segmentCount = qualities.reduce((sum, quality) => sum + (quality.segmentCount ?? 0), 0);
  const segmentNoSpeechProbabilities = qualities.flatMap(quality => quality.segmentNoSpeechProbabilities ?? []);
  return {
    ...first,
    rawText,
    formattedText: rawText,
    detectedLanguage: first.detectedLanguage ?? results.find(result => result.detectedLanguage)?.detectedLanguage ?? null,
    quality: qualities.length > 0
      ? {
        ...qualities[0]!,
        avgLogprob: averageNullable(qualities.map(quality => quality.avgLogprob)),
        compressionRatio: averageNullable(qualities.map(quality => quality.compressionRatio)),
        noSpeechProbability: maxNullable(qualities.map(quality => quality.noSpeechProbability)),
        segmentCount: segmentCount > 0 ? segmentCount : undefined,
        segmentNoSpeechProbabilities: segmentNoSpeechProbabilities.length > 0 ? segmentNoSpeechProbabilities : undefined,
        transcriptLength: rawText.length,
        chunkCount: chunks.length,
        chunkDurationsSeconds: chunks.map(chunk => Number(chunk.durationSeconds.toFixed(3))),
        chunkOverlapSeconds: STT_CHUNK_OVERLAP_SECONDS,
      }
      : first.quality,
  };
}

function mergeTranscriptParts(parts: string[]): string {
  return parts
    .map(part => part.trim())
    .filter(Boolean)
    .reduce((merged, part) => mergeTranscriptPair(merged, part), "")
    .trim();
}

function mergeTranscriptPair(left: string, right: string): string {
  if (!left) return right;
  const leftWords = normalizedWords(left);
  const rightWords = normalizedWords(right);
  const maxOverlap = Math.min(30, leftWords.length, rightWords.length);
  for (let count = maxOverlap; count >= 3; count -= 1) {
    const leftTail = leftWords.slice(leftWords.length - count).join(" ");
    const rightHead = rightWords.slice(0, count).join(" ");
    if (leftTail === rightHead) {
      return joinTranscriptText(left, dropFirstWords(right, count));
    }
  }
  return joinTranscriptText(left, right);
}

function joinTranscriptText(left: string, right: string): string {
  const trimmedLeft = left.trim();
  const trimmedRight = right.trim();
  if (!trimmedLeft) return trimmedRight;
  if (!trimmedRight) return trimmedLeft;
  if (/^[,.;:!?]/.test(trimmedRight)) return `${trimmedLeft}${trimmedRight}`;
  return `${trimmedLeft} ${trimmedRight}`;
}

function normalizedWords(text: string): string[] {
  return text
    .toLowerCase()
    .match(/[a-z0-9']+/g) ?? [];
}

function dropFirstWords(text: string, count: number): string {
  let seen = 0;
  for (const match of text.matchAll(/[a-z0-9']+/gi)) {
    seen += 1;
    if (seen === count) {
      return text.slice((match.index ?? 0) + match[0].length).trimStart();
    }
  }
  return "";
}

function averageNullable(values: Array<number | null | undefined>): number | null {
  const finite = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (finite.length === 0) return null;
  return finite.reduce((sum, value) => sum + value, 0) / finite.length;
}

function maxNullable(values: Array<number | null | undefined>): number | null {
  const finite = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (finite.length === 0) return null;
  return Math.max(...finite);
}

function providerName(id: string): string {
  return KNOWN_PROVIDERS.find((provider) => provider.id === id)?.name ?? id;
}

// User-facing reason no transcription provider could run, naming the provider as Settings shows it.
export function messageForEmptyChain(settings: Settings, primaryId: string, missingKey: boolean): string {
  if (settings.offlineMode === "always-offline") {
    return "Offline mode is enabled, but Local Whisper is not available. Go to Settings → Offline Mode to download or load a model.";
  }
  const name = providerName(primaryId);
  if (missingKey) return `${name} needs an API key. Add it in Settings → API & Providers.`;
  return `${name} is not available right now. Pick another provider in Settings → API & Providers.`;
}

function isAuthError(error: unknown): boolean {
  if (isRecord(error) && (error.status === 401 || error.status === 403)) return true;
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return msg.includes("401") || msg.includes("403") || msg.includes("unauthorized") || msg.includes("authentication") || msg.includes("invalid api key") || msg.includes("incorrect api key");
}

export function classifyTranscriptionError(error: unknown): { class: RecoveryErrorClass; retryable: boolean; permanent: boolean } {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  const statusMatch = message.match(/\b(4\d\d|5\d\d)\b/);
  const objectStatus = isRecord(error) && typeof error.status === "number" ? error.status : null;
  const status = objectStatus ?? (statusMatch ? Number(statusMatch[1]) : null);
  if (isAuthError(error)) return { class: "authentication", retryable: false, permanent: true };
  if (message.includes("permission") || message.includes("access denied")) return { class: "permission_denied", retryable: false, permanent: true };
  if ((message.includes("invalid") || message.includes("required") || message.includes("not configured")) && (message.includes("config") || message.includes("base url") || message.includes("model") || message.includes("api key"))) return { class: "invalid_config", retryable: false, permanent: true };
  if (message.includes("malformed") || message.includes("invalid audio") || message.includes("unsupported audio")) return { class: "malformed_audio", retryable: false, permanent: true };
  if (status === 429 || message.includes("rate limit") || message.includes("too many requests")) return { class: "rate_limit", retryable: true, permanent: false };
  if ((status !== null && status >= 500) || message.includes("temporarily unavailable") || message.includes("service unavailable")) return { class: "provider_5xx", retryable: true, permanent: false };
  if (message.includes("network") || message.includes("fetch failed") || message.includes("econn") || message.includes("timeout") || message.includes("timed out") || message.includes("did not answer in time") || message.includes("temporar")) return { class: "transient_network", retryable: true, permanent: false };
  return { class: "transcription_error", retryable: false, permanent: true };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function configuredApiKeyFor(settings: Settings, providerId: string): string | null {
  if ((providerId === "groq" || providerId === "groq-llm") && settings.groqApiKey) return settings.groqApiKey;
  const providerKey = settings.providerApiKeys?.find((candidate) => candidate.providerId === providerId)?.key;
  return providerKey || null;
}

const LIST_MARKER_START_RE = /^([-*•]\s+|\d+[.)]\s+)/;

function lastNonEmptyLine(text: string): string {
  const lines = text.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim();
    if (line) return line;
  }
  return "";
}

function joinFormattedChunks(chunks: readonly string[]): string {
  let joined = "";
  for (const rawChunk of chunks) {
    const chunk = rawChunk.trim();
    if (!chunk) continue;
    if (!joined) {
      joined = chunk;
      continue;
    }
    const separator = LIST_MARKER_START_RE.test(chunk) || LIST_MARKER_START_RE.test(lastNonEmptyLine(joined))
      ? "\n"
      : " ";
    joined = `${joined}${separator}${chunk}`;
  }
  return joined;
}

function aggregateFormatResults(text: string, blockResults: readonly FormatTranscriptTraceResult[]): FormatTranscriptTraceResult {
  const usedFallback = blockResults.some((r) => r.formatterUsed === "guard-fallback");
  const missingWords = blockResults.flatMap((r) => r.contentGuardVerdict?.missingWords ?? []);
  // A failed or rejected chunk sets the trace status, so one bad chunk is never hidden behind a good one.
  const summary = blockResults.find((r) => r.formatterStatusReason === FORMATTER_KEY_REJECTED_REASON)
    ?? blockResults.find((r) => r.formatterStatus === "failed" || r.formatterStatus === "rejected")
    ?? blockResults.find((r) => r.formatterUsed === "llm")
    ?? blockResults[0];
  // Only a ran aggregate counts as LLM output; a failed or rejected chunk makes the whole result unformatted.
  const aggregateRan = summary?.formatterStatus === "ran";
  const partiallyFormatted = !aggregateRan && blockResults.some((r) => r.formatterStatus === "ran") ? true : undefined;

  if (usedFallback) {
    return {
      text,
      formatterUsed: "guard-fallback",
      formatterStatus: summary?.formatterStatus,
      formatterStatusReason: summary?.formatterStatusReason,
      contentGuardVerdict: { passed: false, missingWords },
      partiallyFormatted,
    };
  }

  return {
    text,
    formatterUsed: aggregateRan ? "llm" : "none",
    formatterStatus: summary?.formatterStatus,
    formatterStatusReason: summary?.formatterStatusReason,
    contentGuardVerdict: aggregateRan ? { passed: true } : undefined,
    partiallyFormatted,
  };
}

function hasParagraphBreak(text: string): boolean {
  return /\r?\n[ \t]*\r?\n/.test(text);
}

function splitParagraphParts(text: string): Array<{ type: "text" | "separator"; value: string }> {
  return text
    .split(/(\r?\n[ \t]*\r?\n(?:[ \t]*\r?\n)*)/g)
    .filter(part => part.length > 0)
    .map(part => hasParagraphBreak(part)
      ? { type: "separator" as const, value: normalizeParagraphSeparator(part) }
      : { type: "text" as const, value: part });
}

function normalizeParagraphSeparator(separator: string): string {
  const newlineCount = separator.match(/\r?\n/g)?.length ?? 2;
  return "\n".repeat(Math.max(2, newlineCount));
}

const MAX_SPEECH_CONTEXT_CHARS = 600;
const MAX_SPEECH_CONTEXT_ITEMS = 24;

export function buildSpeechContextPrompt(
  settings: Pick<Settings, "customCorrections">,
  speechContext?: { trimmedDurationSeconds: number; speechGatePassed: boolean },
): string | undefined {
  if (!speechContext?.speechGatePassed) return undefined;
  return buildVocabularyTerms(settings).join(", ") || undefined;
}

// Enabled dictionary spellings, used as vocabulary hints on every clip, short ones included.
export function buildVocabularyTerms(settings: Pick<Settings, "customCorrections">): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const correction of settings.customCorrections ?? []) {
    if (correction.enabled === false) continue;
    const term = normalizeSpeechContextTerm(correction.written);
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }

  const capped: string[] = [];
  let length = 0;
  for (const term of terms.slice(0, MAX_SPEECH_CONTEXT_ITEMS)) {
    const nextLength = length === 0 ? term.length : length + ", ".length + term.length;
    if (nextLength > MAX_SPEECH_CONTEXT_CHARS) break;
    capped.push(term);
    length = nextLength;
  }
  return capped;
}

function normalizeSpeechContextTerm(value: string | undefined): string | null {
  const term = value?.replace(/\s+/g, " ").trim();
  if (!term || term.length < 2 || term.length > 40) return null;
  if (/\d/.test(term)) return null;
  if (term.split(/\s+/).length > 3) return null;
  return term;
}
