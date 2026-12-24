import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@shared/defaults";
import { applyRecoveryTransition, createRecoveryEntry, type RecoveryEntry, type RecoveryEntrySeed, type RecoveryInsertionPreparation, type RecoveryTransitionInput } from "@shared/recovery";
import { captureSessionSettings } from "@shared/sessionSettings";
import type { AudioClip, DictationEntry, DictationTrace, RecoveryErrorClass, Settings } from "@shared/types";
import { DictationService } from "./dictation.fixture";
import { nativeBridge } from "@main/nativeBridge";

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getVersion: () => "1.1.3",
    getName: () => "Vaani Test",
    getPath: (name: string) => `/tmp/vaani-test/${name}`,
  },
  BrowserWindow: class BrowserWindowMock {},
  systemPreferences: {
    getMediaAccessStatus: vi.fn(() => "granted"),
    isTrustedAccessibilityClient: vi.fn(() => true),
  },
}));

function makeSpeechClip(durationSeconds = 1.4): AudioClip {
  const sampleRate = 16_000;
  const count = Math.round(sampleRate * durationSeconds);
  const pcmData = new Array<number>(count);
  for (let i = 0; i < count; i += 1) {
    pcmData[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  const frameCount = Math.ceil(durationSeconds / 0.02);
  return {
    pcmData,
    sampleRate,
    durationSeconds,
    rmsFrames: new Array<number>(frameCount).fill(0.07),
  };
}

function makeSilentTailClip(): AudioClip {
  return {
    pcmData: [0],
    sampleRate: 16_000,
    durationSeconds: 1 / 16_000,
    rmsFrames: [0],
  };
}

function createHarness(settingsOverrides: Partial<Settings> = {}) {
  const currentSettings: Settings = {
    ...DEFAULT_SETTINGS,
    liveInsertionEnabled: true,
    cleanupEnabled: false,
    ...settingsOverrides,
  };
  const historyAppend = vi.fn(async (_entry: DictationEntry) => {});
  const overlay = {
    setPressed: vi.fn(),
    setRecording: vi.fn(),
    setProcessing: vi.fn(),
    setSuccess: vi.fn(),
    setError: vi.fn(),
    hide: vi.fn(),
    updateBars: vi.fn(),
    setStatusMessage: vi.fn(),
    setPaused: vi.fn(),
    showDictionaryPrompt: vi.fn(),
    showSnippetPrompt: vi.fn(),
  };
  let appBundleId = "com.apple.Notes";
  let appName = "Notes";
  let focusedValue = "";
  (nativeBridge as { getFocusedValue?: () => string | null }).getFocusedValue = vi.fn(() => focusedValue);
  (nativeBridge as { getFocusedSelection?: () => { location: number; length: number } | null }).getFocusedSelection = vi.fn(() => ({ location: focusedValue.length, length: 0 }));
  (nativeBridge as { getFocusedElementIdentity?: () => string | null }).getFocusedElementIdentity = vi.fn(() => `${appBundleId}:editor`);
  const inject = vi.fn(async (text: string, _target?: unknown, options?: { onDispatch?: () => void }) => {
    options?.onDispatch?.();
    focusedValue += text;
    return { success: true as const, method: "ax" as const };
  });
  const transcribe = vi.fn(async (_clip: AudioClip) => ({
    rawText: "Hello world.",
    formattedText: "Hello world.",
    language: "en",
    detectedLanguage: "en",
  }));

  let recoveryEntry: RecoveryEntry | null = null;
  const recovery = {
    create: vi.fn(async (next: RecoveryEntry | RecoveryEntrySeed) => {
      recoveryEntry = "schemaVersion" in next
        ? next
        : createRecoveryEntry({ ...next, settingsSnapshot: captureSessionSettings(currentSettings) });
      return recoveryEntry;
    }),
    getById: vi.fn(async () => recoveryEntry ?? undefined),
    transition: vi.fn(async (input: RecoveryTransitionInput) => {
      if (!recoveryEntry) throw new Error("No recovery entry");
      recoveryEntry = applyRecoveryTransition(recoveryEntry, input);
      return recoveryEntry;
    }),
    prepareInsertion: vi.fn(async (_id: string, _sessionId: string, preparation: RecoveryInsertionPreparation) => {
      if (!recoveryEntry) throw new Error("No recovery entry");
      recoveryEntry = { ...recoveryEntry, insertion: { status: "pending", outcome: "pending", ...preparation } };
      return recoveryEntry;
    }),
    recordInsertionOutcome: vi.fn(async (_id: string, _sessionId: string, outcome: "delivered" | "copied" | "recoverable", details: { method?: "ax" | "clipboard" | null; reason?: RecoveryErrorClass; detail?: string } = {}) => {
      if (!recoveryEntry) throw new Error("No recovery entry");
      recoveryEntry = applyRecoveryTransition(recoveryEntry, {
        entryId: recoveryEntry.id,
        sessionId: recoveryEntry.sessionId,
        transitionId: `outcome:${recoveryEntry.attempt + 1}`,
        to: outcome === "delivered" ? "delivered" : outcome === "copied" ? "copied" : "recoverable",
        attempt: recoveryEntry.attempt + 1,
        occurredAt: new Date().toISOString(),
        buildIdentifier: recoveryEntry.buildIdentifier,
        insertion: { ...(recoveryEntry.insertion ?? { status: "pending" }), status: outcome === "delivered" ? "verified" : "failed", outcome, ...details },
        terminal: outcome === "recoverable" ? null : outcome,
      });
      return recoveryEntry;
    }),
  };

  const recoveryAudio = {
    spool: vi.fn(async () => ({ mode: "full" as const, audio: { kind: "encrypted-session-file" as const, path: "/tmp/recovery.enc" } })),
    deleteForSession: vi.fn(async () => {}),
    withDecryptedAudio: vi.fn(async () => { throw new Error("unused"); }),
  };

  let trace: DictationTrace | null = null;
  const traces = {
    upsert: vi.fn(async (next: DictationTrace) => { trace = next; }),
    updateById: vi.fn(async (_id: string, updater: (current: DictationTrace) => DictationTrace) => {
      if (!trace) throw new Error("Trace not initialized");
      trace = updater(trace);
      return trace;
    }),
    getById: vi.fn(async () => trace ?? undefined),
    getBySessionId: vi.fn(async () => trace ?? undefined),
  };

  let sessionCounter = 0;
  const service = new DictationService(
    null,
    { get: () => currentSettings, update: vi.fn(() => currentSettings) } as never,
    { append: historyAppend } as never,
    vi.fn(),
    overlay as never,
    {
      createSessionId: () => `live-session-${++sessionCounter}`,
      getMicrophonePermission: () => "granted",
      appDetector: {
        getContext: () => ({ appBundleId, appName, pid: 100, context: "default" as const }),
      },
      recorder: {
        isReady: () => true,
        startRecording: () => true,
        stopRecording: () => true,
        abortRecording: vi.fn(),
      },
      transcription: {
        transcribe,
        formatTranscript: async (text: string) => text,
      },
      injector: { inject },
      recovery,
      recoveryAudio,
      recoveryReady: () => true,
      traces: traces as never,
    },
  );

  return {
    service,
    inject,
    transcribe,
    historyAppend,
    recovery,
    recoveryAudio,
    getRecoveryEntry: () => recoveryEntry,
    getTrace: () => trace,
    setFocus: (nextBundleId: string, nextAppName: string) => {
      appBundleId = nextBundleId;
      appName = nextAppName;
    },
  };
}

describe("DictationService live progressive insertion", () => {
  it("inserts completed sentences progressively in order and saves one combined History entry", async () => {
    const harness = createHarness();
    harness.transcribe
      .mockResolvedValueOnce({ rawText: "First sentence.", formattedText: "First sentence.", language: "en", detectedLanguage: "en" })
      .mockResolvedValueOnce({ rawText: "Second sentence.", formattedText: "Second sentence.", language: "en", detectedLanguage: "en" });

    harness.service.beginHotkeySession();
    harness.service.reportRecorderStarted("live-session-1");

    harness.service.submitLiveSegment({
      sessionId: "live-session-1",
      segmentIndex: 0,
      clip: makeSpeechClip(1.5),
    });

    await vi.waitFor(() => expect(harness.inject).toHaveBeenCalledTimes(1));
    expect(harness.inject.mock.calls[0]?.[0]).toBe("First sentence.");

    harness.service.endHotkeySession();
    await harness.service.submitAudioClip({
      sessionId: "live-session-1",
      clip: makeSpeechClip(1.2),
    });

    expect(harness.inject).toHaveBeenCalledTimes(2);
    expect(harness.inject.mock.calls[1]?.[0]).toBe(" Second sentence.");
    expect(harness.historyAppend).toHaveBeenCalledTimes(1);
    expect(harness.historyAppend.mock.calls[0]?.[0]).toMatchObject({
      rawText: "First sentence. Second sentence.",
      cleanedText: "First sentence. Second sentence.",
      injectionStatus: "injected",
      injectionMethod: "ax",
    });
  });

  it("finishes cleanly when stop produces an empty silent tail after live segments", async () => {
    const harness = createHarness();
    harness.transcribe.mockResolvedValueOnce({
      rawText: "Only sentence.",
      formattedText: "Only sentence.",
      language: "en",
      detectedLanguage: "en",
    });

    harness.service.beginHotkeySession();
    harness.service.reportRecorderStarted("live-session-1");

    harness.service.submitLiveSegment({
      sessionId: "live-session-1",
      segmentIndex: 0,
      clip: makeSpeechClip(1.6),
    });

    harness.service.endHotkeySession();
    await harness.service.submitAudioClip({
      sessionId: "live-session-1",
      clip: makeSilentTailClip(),
    });

    expect(harness.transcribe).toHaveBeenCalledTimes(1);
    expect(harness.inject).toHaveBeenCalledTimes(1);
    expect(harness.historyAppend).toHaveBeenCalledTimes(1);
    expect(harness.service.getState()).toMatchObject({
      status: "completed",
      outcome: "injected",
      text: "Only sentence.",
    });
  });

  it("halts later live pastes on focus loss without losing the combined History transcript", async () => {
    const harness = createHarness();
    harness.transcribe
      .mockResolvedValueOnce({ rawText: "In Notes.", formattedText: "In Notes.", language: "en", detectedLanguage: "en" })
      .mockResolvedValueOnce({ rawText: "While in Safari.", formattedText: "While in Safari.", language: "en", detectedLanguage: "en" });

    harness.service.beginHotkeySession();
    harness.service.reportRecorderStarted("live-session-1");

    harness.service.submitLiveSegment({
      sessionId: "live-session-1",
      segmentIndex: 0,
      clip: makeSpeechClip(1.5),
    });
    await vi.waitFor(() => expect(harness.inject).toHaveBeenCalledTimes(1));

    // User switches app focus away from Notes before segment 1 arrives.
    harness.setFocus("com.apple.Safari", "Safari");

    harness.service.submitLiveSegment({
      sessionId: "live-session-1",
      segmentIndex: 1,
      clip: makeSpeechClip(1.5),
    });

    harness.service.endHotkeySession();
    await harness.service.submitAudioClip({
      sessionId: "live-session-1",
      clip: makeSilentTailClip(),
    });

    expect(harness.inject).toHaveBeenCalledTimes(1);
    expect(harness.historyAppend).toHaveBeenCalledTimes(1);
    expect(harness.historyAppend.mock.calls[0]?.[0]).toMatchObject({
      cleanedText: "In Notes. While in Safari.",
      injectionStatus: "saved",
    });
  });

  it("ignores submitLiveSegment when liveInsertionEnabled is false", async () => {
    const harness = createHarness({ liveInsertionEnabled: false });
    harness.service.beginHotkeySession();
    harness.service.reportRecorderStarted("live-session-1");

    harness.service.submitLiveSegment({
      sessionId: "live-session-1",
      segmentIndex: 0,
      clip: makeSpeechClip(1.5),
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(harness.transcribe).not.toHaveBeenCalled();
    expect(harness.inject).not.toHaveBeenCalled();
  });

  it("ignores submitLiveSegment in push-to-talk mode even when liveInsertionEnabled is true", async () => {
    const harness = createHarness({ liveInsertionEnabled: true, dictationMode: "push-to-talk" });
    harness.service.beginHotkeySession();
    harness.service.reportRecorderStarted("live-session-1");

    harness.service.submitLiveSegment({
      sessionId: "live-session-1",
      segmentIndex: 0,
      clip: makeSpeechClip(1.5),
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(harness.transcribe).not.toHaveBeenCalled();
    expect(harness.inject).not.toHaveBeenCalled();
  });

  it("falls back to transcribing full payload.clip when liveQueue missed segments and 0 segments were inserted", async () => {
    const harness = createHarness();
    const fullClip = makeSpeechClip(3.2);
    let rejectSegment1!: (err: Error) => void;
    harness.transcribe
      .mockImplementationOnce(() => new Promise((_res, rej) => { rejectSegment1 = rej; }))
      .mockResolvedValueOnce({
        rawText: "Full fallback transcript.",
        formattedText: "Full fallback transcript.",
        language: "en",
        detectedLanguage: "en",
      });

    harness.service.beginHotkeySession();
    harness.service.reportRecorderStarted("live-session-1");
    // Segment 0 was lost; only segment 1 arrived and has not been inserted yet (0 inserted).
    harness.service.submitLiveSegment({
      sessionId: "live-session-1",
      segmentIndex: 1,
      clip: makeSpeechClip(1.4),
    });

    harness.service.endHotkeySession();
    await harness.service.submitAudioClip({
      sessionId: "live-session-1",
      clip: fullClip,
      liveSegmentCount: 2,
      liveTailClip: null,
    });
    rejectSegment1?.(new Error("aborted"));

    expect(harness.transcribe).toHaveBeenLastCalledWith(fullClip, expect.any(Object));
    expect(harness.service.getState()).toMatchObject({ status: "completed", outcome: "injected", insertionOutcome: "verified" });
    expect(harness.inject).toHaveBeenCalledTimes(1);
    expect(harness.inject.mock.calls[0]?.[0]).toBe("Full fallback transcript.");
    expect(harness.historyAppend.mock.calls[0]?.[0]).toMatchObject({
      cleanedText: "Full fallback transcript.",
      injectionStatus: "injected",
    });
  });

  it("finishes as unconfirmed when a segment is missing after an earlier segment was inserted", async () => {
    const harness = createHarness();
    harness.transcribe.mockResolvedValueOnce({
      rawText: "First sentence.",
      formattedText: "First sentence.",
      language: "en",
      detectedLanguage: "en",
    });

    harness.service.beginHotkeySession();
    harness.service.reportRecorderStarted("live-session-1");

    harness.service.submitLiveSegment({
      sessionId: "live-session-1",
      segmentIndex: 0,
      clip: makeSpeechClip(1.5),
    });
    await vi.waitFor(() => expect(harness.inject).toHaveBeenCalledTimes(1));

    // Renderer reports 2 segments emitted, so segment 1 is missing (gap).
    harness.service.endHotkeySession();
    await harness.service.submitAudioClip({
      sessionId: "live-session-1",
      clip: makeSpeechClip(3.0),
      liveSegmentCount: 2,
      liveTailClip: null,
    });

    // Must not re-paste segment 0 or claim "verified".
    expect(harness.inject).toHaveBeenCalledTimes(1);
    expect(harness.service.getState()).toMatchObject({
      status: "completed",
      insertionOutcome: "unconfirmed",
    });
    expect(harness.historyAppend.mock.calls[0]?.[0]).toMatchObject({
      cleanedText: "First sentence.",
      injectionStatus: "saved",
    });
  });

  it("stores only uninsertedText in recovery and spools full clip on partial live failure", async () => {
    const harness = createHarness({ retainFailedAudio: true });
    const fullClip = makeSpeechClip(3.5);
    harness.transcribe
      .mockResolvedValueOnce({ rawText: "already pasted", formattedText: "Already pasted.", language: "en", detectedLanguage: "en" })
      .mockResolvedValueOnce({ rawText: "needs recovery", formattedText: "Needs recovery.", language: "en", detectedLanguage: "en" });

    harness.service.beginHotkeySession();
    harness.service.reportRecorderStarted("live-session-1");

    harness.service.submitLiveSegment({
      sessionId: "live-session-1",
      segmentIndex: 0,
      clip: makeSpeechClip(1.5),
    });
    await vi.waitFor(() => expect(harness.inject).toHaveBeenCalledTimes(1));

    harness.setFocus("com.apple.Safari", "Safari");
    harness.service.endHotkeySession();
    await harness.service.submitAudioClip({
      sessionId: "live-session-1",
      clip: fullClip,
      liveSegmentCount: 1,
      liveTailClip: makeSpeechClip(1.5),
    });
    await harness.service.flushRecovery();

    expect(harness.recoveryAudio.spool).toHaveBeenCalledWith(expect.any(Object), fullClip, expect.any(Number));
    expect(harness.getRecoveryEntry()?.text).toMatchObject({
      rawTranscript: "needs recovery",
      formattedText: "needs recovery",
      cleanedText: "needs recovery",
    });
    expect(harness.historyAppend.mock.calls[0]?.[0]).toMatchObject({
      cleanedText: "already pasted needs recovery",
      injectionStatus: "saved",
    });
  });

  it("updates activePreparedEntry as each segment inserts so closeForQuit preserves pasted text in History", async () => {
    const harness = createHarness();
    harness.transcribe.mockResolvedValueOnce({
      rawText: "First sentence.",
      formattedText: "First sentence.",
      language: "en",
      detectedLanguage: "en",
    });

    harness.service.beginHotkeySession();
    harness.service.reportRecorderStarted("live-session-1");

    harness.service.submitLiveSegment({
      sessionId: "live-session-1",
      segmentIndex: 0,
      clip: makeSpeechClip(1.5),
    });
    await vi.waitFor(() => expect(harness.inject).toHaveBeenCalledTimes(1));

    await harness.service.closeForQuit();

    expect(harness.historyAppend).toHaveBeenCalledTimes(1);
    expect(harness.historyAppend.mock.calls[0]?.[0]).toMatchObject({
      cleanedText: "First sentence.",
      injectionStatus: "saved",
    });
    expect(harness.getTrace()).toMatchObject({
      outcome: "unconfirmed",
    });
  });

  it("fails with transcription_error rather than no_speech when all live segments fail STT", async () => {
    const harness = createHarness();
    harness.transcribe.mockRejectedValue(new Error("STT offline"));

    harness.service.beginHotkeySession();
    harness.service.reportRecorderStarted("live-session-1");

    harness.service.submitLiveSegment({
      sessionId: "live-session-1",
      segmentIndex: 0,
      clip: makeSpeechClip(1.5),
    });

    harness.service.endHotkeySession();
    await harness.service.submitAudioClip({
      sessionId: "live-session-1",
      clip: makeSpeechClip(1.5),
      liveSegmentCount: 1,
      liveTailClip: null,
    });

    expect(harness.service.getState()).toMatchObject({
      status: "error",
    });
    expect(harness.getTrace()).toMatchObject({
      outcome: "failed",
      rejectionReason: "transcription_error",
    });
  });
});
