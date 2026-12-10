import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@shared/defaults";
import type { AudioClip, DictationEntry, Settings } from "@shared/types";
import { DictationService } from "./dictation.fixture";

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
  const inject = vi.fn(async (_text: string) => ({ success: true as const, method: "ax" as const }));
  const transcribe = vi.fn(async (_clip: AudioClip) => ({
    rawText: "Hello world.",
    formattedText: "Hello world.",
    language: "en",
    detectedLanguage: "en",
  }));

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
    },
  );

  return {
    service,
    inject,
    transcribe,
    historyAppend,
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
});
