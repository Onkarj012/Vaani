import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@shared/defaults";
import type { AudioClip, Settings, TranscriptionResult } from "@shared/types";
import type { TranscriptionProvider } from "@main/providers/types";
import { RequestTimeoutError } from "@main/cancellation";
import { fetchWithTimeout } from "@main/providers/shared/audioUtils";
import { TranscriptionCancelledError, TranscriptionDeadlineExceededError, TranscriptionService } from "@main/transcription";

const registryState = vi.hoisted(() => ({
  providers: new Map<string, TranscriptionProvider>(),
}));

vi.mock("@main/providers", () => ({
  getProviderRegistry: () => ({
    getTranscription: (id: string) => registryState.providers.get(id),
    getFormatting: () => undefined,
  }),
}));

type Transcribe = TranscriptionProvider["transcribe"];

const clip: AudioClip = { pcmData: new Float32Array([0.1, 0.2]), sampleRate: 16_000, durationSeconds: 1, rmsFrames: [0.1] };
const TWO_MINUTES_MS = 120_000;
const GROQ_TIMEOUT = "Groq did not answer in time.";
const FALLBACK_REASON = "Groq Whisper timed out in the last two minutes, so OpenRouter runs first.";

function result(rawText: string): TranscriptionResult {
  return { rawText, formattedText: rawText, language: "en" };
}

function provider(id: string, transcribe: Transcribe, requiresApiKey = true): TranscriptionProvider {
  return { id, name: id, requiresApiKey, models: [], transcribe, isAvailable: vi.fn(async () => true) };
}

function timeout(): Transcribe {
  return async () => {
    throw new RequestTimeoutError(GROQ_TIMEOUT);
  };
}

// Never answers on its own. It rejects only when the caller's signal aborts.
function stalled(): Transcribe {
  return (_clip, options) => new Promise<TranscriptionResult>((_resolve, reject) => {
    options.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
  });
}

// Answers after `ms` of fake time, unless the caller's signal aborts first.
function answersAfter(ms: number, rawText: string): Transcribe {
  return (_clip, options) => new Promise<TranscriptionResult>((resolve, reject) => {
    const timer = setTimeout(() => resolve(result(rawText)), ms);
    options.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("aborted", "AbortError"));
    }, { once: true });
  });
}

function settingsFor(overrides: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    transcriptionProvider: "groq",
    groqApiKey: "fake-groq-key",
    failoverEnabled: true,
    providerApiKeys: [{ providerId: "openrouter", key: "fake-openrouter-key" }],
    ...overrides,
  };
}

// The settings object is returned so a test can change it between dictations.
function setup(groq: Transcribe, openrouter: Transcribe, overrides: Partial<Settings> = {}) {
  const settings = settingsFor(overrides);
  registryState.providers.set("groq", provider("groq", groq));
  registryState.providers.set("openrouter", provider("openrouter", openrouter));
  return { settings, service: new TranscriptionService(() => settings) };
}

beforeEach(() => {
  registryState.providers.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a provider timeout starts a cooldown", () => {
  it("starts a two-minute cooldown after the primary's request times out", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });

    expect(groq).toHaveBeenCalledTimes(1);
  });

  it("counts the primary's own deadline as a timeout", async () => {
    const groq = vi.fn<Transcribe>(stalled());
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    // A 2 s clip with a 30 s budget. The primary's share ends 20 s in, so its own scope aborts.
    const pending = service.transcribe(clip, { deadlineAt: Date.now() + 30_000 });
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(pending).resolves.toMatchObject({ rawText: "fallback" });

    const second = service.transcribe(clip, { deadlineAt: Date.now() + 30_000 });
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(second).resolves.toMatchObject({ rawText: "fallback" });

    expect(groq).toHaveBeenCalledTimes(1);
  });

  it("reports Groq's own request deadline as a typed timeout with the same user message", async () => {
    vi.stubGlobal("fetch", vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    })));
    const { GroqSttProvider } = await import("@main/providers/groq/groqStt");

    const failure = GroqSttProvider.transcribe(clip, { apiKey: "fake-groq-key", temperature: 0 }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(6_200);

    const error = await failure;
    expect(error).toBeInstanceOf(RequestTimeoutError);
    expect((error as Error).message).toBe(GROQ_TIMEOUT);
  });

  // OpenAI and Deepgram call this helper too. Either one can be the primary, so either can be a non-last provider.
  it("gives OpenAI and Deepgram the same typed signal, because they share the STT timeout helper", async () => {
    vi.stubGlobal("fetch", vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    })));

    const failure = fetchWithTimeout("http://127.0.0.1:9/stub", { method: "POST" }, 1_000).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_000);

    const error = await failure;
    expect(error).toBeInstanceOf(RequestTimeoutError);
    expect((error as Error).message).toBe("Request timed out.");
  });

  it.each([
    ["an auth error", Object.assign(new Error("Groq rejected the API key."), { status: 401 })],
    ["a rate limit", new Error("Groq rate limit reached.")],
    ["a 500 response", new Error("Groq API request failed with status 500.")],
    ["a refused connection", new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) })],
  ])("does not start a cooldown after %s", async (_name, failure) => {
    const groq = vi.fn<Transcribe>().mockRejectedValueOnce(failure).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });

    expect(groq).toHaveBeenCalledTimes(2);
  });

  it("does not start a cooldown for a low-confidence transcript", async () => {
    const lowConfidence: TranscriptionResult = {
      ...result("unsure"),
      quality: { provider: "groq", attemptCount: 1, supportsConfidence: true, transcriptLength: 6, avgLogprob: -2 },
    };
    const groq = vi.fn<Transcribe>().mockResolvedValueOnce(lowConfidence).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);
    // Clips of 2 s or less with a few words keep a low-confidence result, so this needs a longer one.
    const longer: AudioClip = { ...clip, durationSeconds: 3 };

    await expect(service.transcribe(longer)).resolves.toMatchObject({ rawText: "fallback" });
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
  });

  it("does not start a cooldown for a fallback that the user cancels", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockImplementationOnce(stalled()).mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);
    const controller = new AbortController();

    const pending = service.transcribe(clip, { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(1);
    expect(openrouter).toHaveBeenCalledOnce();
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(TranscriptionCancelledError);

    // OpenRouter was cancelled, not timed out, so it is not cooling and does not move. Groq is still cooling.
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });
    expect(openrouter).toHaveBeenCalledTimes(2);
    expect(groq).toHaveBeenCalledTimes(1);
  });

  it("does not start a cooldown when the overall deadline passes first", async () => {
    // The primary ignores its own abort signal and reports its timeout only after the overall deadline.
    const groq = vi.fn<Transcribe>()
      .mockImplementationOnce(() => new Promise<TranscriptionResult>((_resolve, reject) => {
        setTimeout(() => reject(new RequestTimeoutError(GROQ_TIMEOUT)), 30_000);
      }))
      .mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    const pending = service.transcribe(clip, { deadlineAt: Date.now() + 30_000 }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toBeInstanceOf(TranscriptionDeadlineExceededError);

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
    expect(openrouter).not.toHaveBeenCalled();
    expect(groq).toHaveBeenCalledTimes(2);
  });

  it("does not cool a last provider that times out", async () => {
    const groq = vi.fn<Transcribe>().mockRejectedValueOnce(new Error("Groq API request failed with status 500.")).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    await expect(service.transcribe(clip)).rejects.toThrow(GROQ_TIMEOUT);
    await expect(service.transcribe(clip, { providerOverride: "openrouter" })).resolves.toMatchObject({ rawText: "fallback" });
    expect(groq).toHaveBeenCalledTimes(1);
  });
});

describe("overlapping dictations and cancellation", () => {
  it.each(["success", "timeout"] as const)("a cancelled request's late %s leaves another dictation's cooldown intact", async (completion) => {
    let resolveOld!: (value: TranscriptionResult) => void;
    let rejectOld!: (reason: Error) => void;
    const groq = vi.fn<Transcribe>()
      .mockImplementationOnce(() => new Promise<TranscriptionResult>((resolve, reject) => {
        resolveOld = resolve;
        rejectOld = reject;
      }))
      .mockImplementationOnce(timeout())
      .mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);
    const controller = new AbortController();
    const old = service.transcribe(clip, { signal: controller.signal }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1);
    expect(groq).toHaveBeenCalledTimes(1);
    controller.abort();

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });
    if (completion === "success") resolveOld(result("cancelled primary"));
    else rejectOld(new RequestTimeoutError(GROQ_TIMEOUT));
    expect(await old).toBeInstanceOf(TranscriptionCancelledError);

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });
    expect(groq).toHaveBeenCalledTimes(2);
    expect(openrouter).toHaveBeenCalledTimes(2);
  });

  it("user cancellation wins when it races the provider deadline", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(stalled()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);
    const controller = new AbortController();
    const pending = service.transcribe(clip, { signal: controller.signal, deadlineAt: Date.now() + 30_000 }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1);

    // Run the provider deadline and user cancellation before the rejection continuation runs.
    vi.advanceTimersByTime(19_999);
    controller.abort();
    expect(await pending).toBeInstanceOf(TranscriptionCancelledError);

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
    expect(openrouter).not.toHaveBeenCalled();
  });
});

describe("a cooled provider moves to the end of the chain", () => {
  it("runs the fallback first and does not call the cooled primary", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    await service.transcribe(clip);
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });

    expect(openrouter).toHaveBeenCalledTimes(2);
    expect(groq).toHaveBeenCalledTimes(1);
  });

  it("still tries the cooled primary when the fallback fails, and keeps to two requests", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>()
      .mockResolvedValueOnce(result("fallback"))
      .mockRejectedValueOnce(new Error("OpenRouter API request failed with status 500."));
    const { service } = setup(groq, openrouter);

    await service.transcribe(clip, { retryClip: clip });
    const second = await service.transcribe(clip, { retryClip: clip });

    expect(second).toMatchObject({ rawText: "primary" });
    expect(second.providerAttempts?.map((attempt) => attempt.provider)).toEqual(["openrouter", "groq"]);
    expect(openrouter).toHaveBeenCalledTimes(2);
    expect(groq).toHaveBeenCalledTimes(2);
  });

  it("keeps the fallback's reserved deadline and gives the cooled primary the full deadline", async () => {
    const groq = vi.fn<Transcribe>()
      .mockImplementationOnce(timeout())
      .mockImplementationOnce(answersAfter(5_000, "late primary"));
    const openrouter = vi.fn<Transcribe>()
      .mockResolvedValueOnce(result("fallback"))
      .mockImplementationOnce(stalled());
    const { service } = setup(groq, openrouter);

    await service.transcribe(clip);
    // Overall budget 30 s. The fallback stops at 20 s, leaving 10 s for the cooled primary, which answers at 25 s.
    const pending = service.transcribe(clip, { deadlineAt: Date.now() + 30_000 });
    await vi.advanceTimersByTimeAsync(26_000);

    await expect(pending).resolves.toMatchObject({ rawText: "late primary" });
    expect(openrouter).toHaveBeenCalledTimes(2);
  });
});

describe("the cooldown ends after two minutes", () => {
  it("clears a live cooldown when the provider succeeds with failover off", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { settings, service } = setup(groq, openrouter);

    await service.transcribe(clip);
    settings.failoverEnabled = false;
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
    settings.failoverEnabled = true;

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
    expect(groq).toHaveBeenCalledTimes(3);
    expect(openrouter).toHaveBeenCalledTimes(1);
  });

  it("tries the primary first again once two minutes have passed", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    await service.transcribe(clip);
    vi.advanceTimersByTime(TWO_MINUTES_MS - 1_000);
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });
    expect(groq).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1_000);
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
    expect(groq).toHaveBeenCalledTimes(2);
  });

  it("a success on the cooled primary clears its cooldown at once", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>()
      .mockResolvedValueOnce(result("fallback"))
      .mockRejectedValueOnce(new Error("OpenRouter API request failed with status 500."))
      .mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    await service.transcribe(clip);
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
    vi.advanceTimersByTime(1_000);
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });

    expect(groq).toHaveBeenCalledTimes(3);
    expect(openrouter).toHaveBeenCalledTimes(2);
  });

  it("a new timeout starts a new two-minute cooldown", async () => {
    const groq = vi.fn<Transcribe>()
      .mockImplementationOnce(timeout())
      .mockImplementationOnce(timeout())
      .mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    await service.transcribe(clip);
    vi.advanceTimersByTime(TWO_MINUTES_MS);
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });
    expect(groq).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(TWO_MINUTES_MS - 1_000);
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });
    expect(groq).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(1_000);
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
    expect(groq).toHaveBeenCalledTimes(3);
  });
});

describe("no cooldown when failover is off, there is one provider, the provider is local Whisper, or the call is recovery", () => {
  it("does not start a cooldown when failover is off", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { settings, service } = setup(groq, openrouter, { failoverEnabled: false });

    await expect(service.transcribe(clip)).rejects.toThrow(GROQ_TIMEOUT);
    settings.failoverEnabled = true;

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
    expect(groq).toHaveBeenCalledTimes(2);
  });

  it("does not start a cooldown when there is only one provider", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { settings, service } = setup(groq, openrouter, { providerApiKeys: [] });

    await expect(service.transcribe(clip)).rejects.toThrow(GROQ_TIMEOUT);
    settings.providerApiKeys = [{ providerId: "openrouter", key: "fake-openrouter-key" }];

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
    expect(groq).toHaveBeenCalledTimes(2);
    expect(openrouter).not.toHaveBeenCalled();
  });

  it("local Whisper timeouts never start a cooldown", async () => {
    const local = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("local"));
    const groq = vi.fn<Transcribe>().mockResolvedValue(result("cloud"));
    registryState.providers.set("local-whisper", provider("local-whisper", local, false));
    registryState.providers.set("groq", provider("groq", groq));
    const service = new TranscriptionService(() => settingsFor({ transcriptionProvider: "local-whisper" }));

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "cloud" });
    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "local" });
    expect(local).toHaveBeenCalledTimes(2);
  });

  it("recovery timeouts do not start a cooldown", async () => {
    const groq = vi.fn<Transcribe>(timeout());
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    await expect(service.transcribe(clip, { recovery: true })).resolves.toMatchObject({ rawText: "fallback" });
    groq.mockResolvedValue(result("primary"));

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "primary" });
  });

  it("recovery runs the primary first and does not clear a live cooldown", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    await service.transcribe(clip);
    await expect(service.transcribe(clip, { recovery: true })).resolves.toMatchObject({ rawText: "primary" });
    expect(groq).toHaveBeenCalledTimes(2);

    await expect(service.transcribe(clip)).resolves.toMatchObject({ rawText: "fallback" });
    expect(groq).toHaveBeenCalledTimes(2);
  });
});

describe("the trace says why the fallback ran first", () => {
  it("records the cooldown as the fallbackReason on the first attempt", async () => {
    const groq = vi.fn<Transcribe>().mockImplementationOnce(timeout()).mockResolvedValue(result("primary"));
    const openrouter = vi.fn<Transcribe>().mockResolvedValue(result("fallback"));
    const { service } = setup(groq, openrouter);

    const first = await service.transcribe(clip);
    const second = await service.transcribe(clip);

    expect(first.providerAttempts?.[0]?.fallbackReason).toBeUndefined();
    expect(second.providerAttempts?.[0]).toMatchObject({ provider: "openrouter", fallbackReason: FALLBACK_REASON });
  });
});
