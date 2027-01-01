import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@shared/defaults";
import { pcmToAudioClip } from "@shared/pcmUtils";
import type { AudioClip, InjectionResult, Settings, TranscriptionResult } from "@shared/types";
import type { InjectionOptions, InjectionTarget } from "@main/injection";
import type { TranscribeOptions } from "@main/transcription";
import { SpeechSegmentQueue } from "@main/dictation/speechSegments";
import { nativeBridge } from "@main/nativeBridge";
import { DictationService } from "./dictation.fixture";

vi.mock("electron", () => ({
  app: { isPackaged: false, getVersion: () => "1.1.3", getName: () => "Vaani Test", getPath: (name: string) => `/tmp/vaani-test/${name}`, setActivationPolicy: () => {}, dock: { show: () => Promise.resolve(), hide: () => {} } },
  BrowserWindow: class BrowserWindowMock {},
  session: { defaultSession: { setPermissionRequestHandler: () => {} } },
  systemPreferences: { getMediaAccessStatus: vi.fn(() => "granted"), isTrustedAccessibilityClient: vi.fn(() => true), askForMediaAccess: vi.fn(async () => true) },
}));

const ON: Settings = { ...DEFAULT_SETTINGS, transcribeWhileSpeaking: true, cleanupEnabled: false };

type Reply = { text: string; quality?: TranscriptionResult["quality"] } | Error;
type Transcribe = (clip: AudioClip, options?: TranscribeOptions) => Promise<TranscriptionResult>;

// A clip of steady speech-like audio. Each call makes a distinct object, so replies can be keyed by clip.
function speech(seconds: number): AudioClip {
  return pcmToAudioClip(new Float32Array(Math.round(seconds * 16_000)).map((_, index) => (index % 2 === 0 ? 0.1 : -0.1)), 16_000);
}

function joinedClip(...parts: AudioClip[]): AudioClip {
  const pcm = new Float32Array(parts.reduce((sum, part) => sum + part.pcmData.length, 0));
  let offset = 0;
  for (const part of parts) { pcm.set(part.pcmData, offset); offset += part.pcmData.length; }
  return pcmToAudioClip(pcm, 16_000);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function createService(settings: Settings = ON) {
  let focusedValue = "";
  (nativeBridge as { getFocusedValue?: () => string | null }).getFocusedValue = vi.fn(() => focusedValue);
  (nativeBridge as { getFocusedSelection?: () => { location: number; length: number } | null }).getFocusedSelection = vi.fn(() => ({ location: focusedValue.length, length: 0 }));
  (nativeBridge as { getFocusedElementIdentity?: () => string | null }).getFocusedElementIdentity = vi.fn(() => "test-field");
  const replies = new Map<AudioClip, Reply | Promise<Reply>>();
  const transcribe = vi.fn<Transcribe>(async (clip) => {
    const reply = await (replies.get(clip) ?? { text: "unexpected clip" });
    if (reply instanceof Error) throw reply;
    return { rawText: reply.text, formattedText: reply.text, language: "en", quality: reply.quality };
  });
  const overlay = new Proxy({}, { get: () => vi.fn() });
  const service = new DictationService(
    { webContents: { send: vi.fn() } } as never,
    { get: vi.fn(() => settings), update: vi.fn((patch: Partial<Settings>) => ({ ...settings, ...patch })) } as never,
    { append: vi.fn(), updateById: vi.fn(), getById: vi.fn(), getLatest: vi.fn(), clear: vi.fn() } as never,
    vi.fn(),
    overlay as never,
    {
      recorder: { isReady: vi.fn(() => true), startRecording: vi.fn(() => true), stopRecording: vi.fn(() => true), abortRecording: vi.fn(), pauseRecording: vi.fn(), resumeRecording: vi.fn() },
      transcription: { transcribe, formatTranscript: vi.fn(async (text: string) => text) },
      injector: {
        inject: vi.fn(async (text: string, _target?: InjectionTarget, options?: InjectionOptions): Promise<InjectionResult> => {
          options?.onDispatch?.();
          focusedValue += text;
          return { success: true, method: "clipboard" };
        }),
      },
      appDetector: { getContext: vi.fn(() => ({ appBundleId: "com.apple.TextEdit", appName: "TextEdit", context: "default" as const })) },
      verifierNow: () => 0,
      verifierSleep: async () => undefined,
    },
  );
  const start = (): string => {
    service.beginHotkeySession();
    const sessionId = (service.getState() as { sessionId: string }).sessionId;
    service.reportRecorderStarted(sessionId);
    return sessionId;
  };
  return { service, transcribe, replies, start };
}

// The text the dictation finished with, whether inserted or saved.
const finalText = (service: { getState: () => unknown }) => (service.getState() as { text?: string }).text;
const flush = () => new Promise((done) => setTimeout(done, 0));

describe("transcribe while speaking", () => {
  it("joins segment and tail text in recording order when replies arrive out of order", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, second, tail] = [speech(22), speech(21), speech(6)];
    const firstReply = deferred<Reply>();
    replies.set(first, firstReply.promise);
    replies.set(second, { text: "second part." });
    replies.set(tail, { text: "the end." });
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    service.submitSpeechSegment({ sessionId, segmentIndex: 1, clip: second });
    service.endHotkeySession();
    const done = service.submitAudioClip({ sessionId, clip: joinedClip(first, second, tail), speechSegments: { count: 2, tailClip: tail, tailQuiet: false } });
    await flush();
    // The tail is asked at release, before the earlier segments have answered.
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first, tail]);
    firstReply.resolve({ text: "First part." });
    await done;
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first, tail, second]);
    expect(finalText(service)).toBe("First part. second part. the end.");
  });

  it.each([
    ["fails", new Error("503 service unavailable")],
    ["looks unreliable", { text: "Thanks for watching.", quality: { provider: "groq", attemptCount: 1, supportsConfidence: true, transcriptLength: 20, noSpeechProbability: 0.9 } }],
  ] as const)("sends the whole recording as today when a segment %s", async (_label, badReply) => {
    const { service, transcribe, replies, start } = createService();
    const [first, second, tail] = [speech(22), speech(21), speech(6)];
    const whole = joinedClip(first, second, tail);
    replies.set(first, badReply);
    replies.set(second, { text: "second part." });
    replies.set(tail, { text: "the end." });
    replies.set(whole, { text: "The whole recording." });
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    await flush();
    // After a failure no further segment is sent.
    service.submitSpeechSegment({ sessionId, segmentIndex: 1, clip: second });
    service.endHotkeySession();
    await service.submitAudioClip({ sessionId, clip: whole, speechSegments: { count: 2, tailClip: tail, tailQuiet: false } });
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first, whole]);
    expect(finalText(service)).toBe("The whole recording.");
  });

  it("sends the whole recording when the tail has speech the provider could not read", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, tail] = [speech(22), speech(6)];
    const whole = joinedClip(first, tail);
    replies.set(first, { text: "First part." });
    replies.set(tail, { text: "" });
    replies.set(whole, { text: "The whole recording." });
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    service.endHotkeySession();
    await service.submitAudioClip({ sessionId, clip: whole, speechSegments: { count: 1, tailClip: tail, tailQuiet: false } });
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first, tail, whole]);
    expect(finalText(service)).toBe("The whole recording.");
  });

  it("transcribes a quiet tail together with the part before it, so nothing is guessed about the pause", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, second, tail] = [speech(22), speech(21), speech(1)];
    const secondReply = deferred<Reply>();
    replies.set(first, { text: "First part." });
    replies.set(second, secondReply.promise);
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    service.submitSpeechSegment({ sessionId, segmentIndex: 1, clip: second });
    await flush();
    service.endHotkeySession();
    transcribe.mockImplementationOnce(async () => ({ rawText: "second part, thanks.", formattedText: "", language: "en" }));
    const done = service.submitAudioClip({ sessionId, clip: joinedClip(first, second, tail), speechSegments: { count: 2, tailClip: tail, tailQuiet: true } });
    await flush();
    // The earlier request for the second part is stopped, and the tail is never asked on its own.
    expect(transcribe.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    expect(transcribe).toHaveBeenCalledTimes(3);
    expect(transcribe.mock.calls[2]?.[0].durationSeconds).toBeCloseTo(22, 2);
    await done;
    expect(finalText(service)).toBe("First part. second part, thanks.");
  });

  it("sends the whole recording at once when a quiet tail follows the only part", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, tail] = [speech(22), speech(0.6)];
    const whole = joinedClip(first, tail);
    replies.set(first, { text: "First part." });
    replies.set(tail, { text: "you" });
    replies.set(whole, { text: "The whole recording." });
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    service.endHotkeySession();
    await service.submitAudioClip({ sessionId, clip: whole, speechSegments: { count: 1, tailClip: tail, tailQuiet: true } });
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first, whole]);
    expect(finalText(service)).toBe("The whole recording.");
  });

  it("sends the whole recording when the parts do not cover it", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, tail] = [speech(22), speech(6)];
    const whole = speech(45);
    replies.set(first, { text: "First part." });
    replies.set(tail, { text: "the end." });
    replies.set(whole, { text: "The whole recording." });
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    service.endHotkeySession();
    await service.submitAudioClip({ sessionId, clip: whole, speechSegments: { count: 1, tailClip: tail, tailQuiet: false } });
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first, whole]);
    expect(finalText(service)).toBe("The whole recording.");
  });

  it("does not wait for the tail when finished parts already disagree on the language", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, second, tail] = [speech(22), speech(21), speech(6)];
    const whole = joinedClip(first, second, tail);
    replies.set(whole, { text: "The whole recording." });
    const inLanguage = (text: string, detectedLanguage: string) => async () => ({ rawText: text, formattedText: text, language: "en", detectedLanguage });
    transcribe.mockImplementationOnce(inLanguage("First part.", "english")).mockImplementationOnce(inLanguage("Zweiter Teil.", "german"));
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    service.submitSpeechSegment({ sessionId, segmentIndex: 1, clip: second });
    await flush();
    service.endHotkeySession();
    await service.submitAudioClip({ sessionId, clip: whole, speechSegments: { count: 2, tailClip: tail, tailQuiet: false } });
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first, second, whole]);
    expect(finalText(service)).toBe("The whole recording.");
  });

  it("sends the whole recording as soon as a part fails, without waiting for the others", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, tail] = [speech(22), speech(6)];
    const whole = joinedClip(first, tail);
    const firstReply = deferred<Reply>();
    replies.set(first, firstReply.promise);
    replies.set(tail, new Promise<Reply>(() => undefined));
    replies.set(whole, { text: "The whole recording." });
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    service.endHotkeySession();
    const done = service.submitAudioClip({ sessionId, clip: whole, speechSegments: { count: 1, tailClip: tail, tailQuiet: false } });
    await flush();
    firstReply.resolve(new Error("503 service unavailable"));
    await flush();
    // The tail request is stopped, so it does not hold the link while the whole recording uploads.
    expect(transcribe.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first, tail, whole]);
    await done;
    expect(finalText(service)).toBe("The whole recording.");
  });

  it("sends the whole recording when the recorder's segment count does not match what arrived", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, tail] = [speech(22), speech(6)];
    const whole = joinedClip(first, speech(20), tail);
    replies.set(first, { text: "First part." });
    replies.set(whole, { text: "The whole recording." });
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    service.endHotkeySession();
    await service.submitAudioClip({ sessionId, clip: whole, speechSegments: { count: 2, tailClip: tail, tailQuiet: false } });
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first, whole]);
    expect(finalText(service)).toBe("The whole recording.");
  });

  it("cancels segment requests on cancel and keeps them out of the next dictation", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, second] = [speech(22), speech(21)];
    const firstReply = deferred<Reply>();
    replies.set(first, firstReply.promise);
    const oldSession = start();
    service.submitSpeechSegment({ sessionId: oldSession, segmentIndex: 0, clip: first });
    service.submitSpeechSegment({ sessionId: oldSession, segmentIndex: 1, clip: second });
    await flush();
    const signal = transcribe.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    service.cancelSession();
    expect(signal?.aborted).toBe(true);
    firstReply.resolve({ text: "Old words." });
    await flush();
    // The queued segment of the cancelled dictation is never sent.
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first]);

    const short = speech(2);
    replies.set(short, { text: "New words." });
    const newSession = start();
    // A late segment from the old dictation is ignored.
    service.submitSpeechSegment({ sessionId: oldSession, segmentIndex: 2, clip: speech(20) });
    service.endHotkeySession();
    await service.submitAudioClip({ sessionId: newSession, clip: short });
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first, short]);
    expect(finalText(service)).toBe("New words.");
  });

  it("makes the same request as today for a recording shorter than the first cut", async () => {
    const requests: unknown[] = [];
    for (const settings of [DEFAULT_SETTINGS, ON]) {
      const { service, transcribe, replies, start } = createService({ ...settings, cleanupEnabled: false });
      const clip = speech(8);
      replies.set(clip, { text: "Short dictation." });
      const sessionId = start();
      service.endHotkeySession();
      await service.submitAudioClip({ sessionId, clip });
      expect(transcribe).toHaveBeenCalledTimes(1);
      const [sentClip, options] = transcribe.mock.calls[0]!;
      expect(sentClip).toBe(clip);
      const { signal: _signal, deadlineAt: _deadline, rejectResult: _reject, sessionSettings, ...rest } = options!;
      const { transcribeWhileSpeaking: _flag, ...sessionRest } = sessionSettings as unknown as Record<string, unknown>;
      requests.push({ ...rest, sessionSettings: sessionRest });
    }
    expect(requests[1]).toEqual(requests[0]);
  });

  it.each([
    ["the switch is off", { ...ON, transcribeWhileSpeaking: false }],
    ["offline mode is on", { ...ON, offlineMode: "always-offline" as const }],
    ["local Whisper transcribes", { ...ON, transcriptionProvider: "local-whisper" }],
  ])("sends no segment when %s", async (_label, settings) => {
    const { service, transcribe, replies, start } = createService(settings);
    const [first, tail] = [speech(22), speech(6)];
    const whole = joinedClip(first, tail);
    replies.set(whole, { text: "The whole recording." });
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    await flush();
    expect(transcribe).not.toHaveBeenCalled();
    service.endHotkeySession();
    await service.submitAudioClip({ sessionId, clip: whole, speechSegments: { count: 1, tailClip: tail, tailQuiet: false } });
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([whole]);
    expect(finalText(service)).toBe("The whole recording.");
  });

  it("sends the whole recording instead of waiting on a segment longer than the whole recording would take", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { service, transcribe, replies, start } = createService();
      const [first, tail] = [speech(22), speech(6)];
      const whole = joinedClip(first, tail);
      replies.set(first, new Promise<Reply>(() => undefined));
      replies.set(tail, { text: "the end." });
      replies.set(whole, { text: "The whole recording." });
      const sessionId = start();
      service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
      await vi.advanceTimersByTimeAsync(0);
      service.endHotkeySession();
      const done = service.submitAudioClip({ sessionId, clip: whole, speechSegments: { count: 1, tailClip: tail, tailQuiet: false } });
      let finished = false;
      void done.then(() => { finished = true; });
      for (let step = 0; step < 100 && !finished; step += 1) await vi.advanceTimersByTimeAsync(100);
      await done;
      expect(transcribe.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([first, tail, whole]);
      expect(finalText(service)).toBe("The whole recording.");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["short", () => speech(2)],
    ["long but mostly silent, with one noise burst", () => pcmToAudioClip(new Float32Array(8 * 16_000).map((_, index) => (index > 16_000 && index < 16_320 ? 0.1 : 0.0005) * (index % 2 === 0 ? 1 : -1)), 16_000)],
  ])("does not send a last part on its own when it is %s", async (_label, makeTail) => {
    const { service, transcribe, replies, start } = createService();
    const [first, second, tail] = [speech(22), speech(21), makeTail()];
    replies.set(first, { text: "First part." });
    replies.set(second, { text: "second part." });
    replies.set(tail, { text: "you" });
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    service.submitSpeechSegment({ sessionId, segmentIndex: 1, clip: second });
    await flush();
    service.endHotkeySession();
    transcribe.mockImplementationOnce(async () => ({ rawText: "second part, done.", formattedText: "", language: "en" }));
    // The recorder heard something above its pause level, so it does not call the tail quiet.
    await service.submitAudioClip({ sessionId, clip: joinedClip(first, second, tail), speechSegments: { count: 2, tailClip: tail, tailQuiet: false } });
    expect(transcribe.mock.calls.map(([clip]) => clip)).not.toContain(tail);
    expect(finalText(service)).toBe("First part. second part, done.");
  });

  it("stops part requests and inserts nothing when the dictation fails after release", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, tail] = [speech(22), speech(6)];
    const tailReply = deferred<Reply>();
    replies.set(first, { text: "First part." });
    replies.set(tail, tailReply.promise);
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    await flush();
    service.endHotkeySession();
    const done = service.submitAudioClip({ sessionId, clip: joinedClip(first, tail), speechSegments: { count: 1, tailClip: tail, tailQuiet: false } });
    await flush();
    service.handleRecorderFailure({ sessionId, message: "The microphone was unplugged." });
    expect(transcribe.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    tailReply.resolve({ text: "the end." });
    await done;
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(service.getState().status).toBe("error");
  });

  it("checks coverage by samples, not by the duration a part reports", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, tail] = [speech(21.25), speech(6)];
    const whole = speech(28);
    replies.set(whole, { text: "The whole recording." });
    const reported = { ...first, durationSeconds: 22 };
    replies.set(reported, { text: "First part." });
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: reported });
    service.endHotkeySession();
    await service.submitAudioClip({ sessionId, clip: whole, speechSegments: { count: 1, tailClip: tail, tailQuiet: false } });
    expect(transcribe.mock.calls.map(([clip]) => clip)).toEqual([reported, whole]);
  });

  it("stops segment requests as soon as the recording fails", async () => {
    const { service, transcribe, replies, start } = createService();
    const [first, second] = [speech(22), speech(21)];
    replies.set(first, new Promise<Reply>(() => undefined));
    const sessionId = start();
    service.submitSpeechSegment({ sessionId, segmentIndex: 0, clip: first });
    service.submitSpeechSegment({ sessionId, segmentIndex: 1, clip: second });
    await flush();
    service.handleRecorderFailure({ sessionId, message: "The microphone was unplugged." });
    expect(transcribe.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(1);
  });
});

describe("SpeechSegmentQueue wait limit", () => {
  it("is set by the audio still missing, not by how long one part has been stuck", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const parts = Array.from({ length: 14 }, () => speech(20));
      const tail = speech(20);
      const stuck = parts.at(-1)!;
      const queue = new SpeechSegmentQueue((clip) => new Promise((done) => {
        if (clip !== stuck) setTimeout(() => done({ rawText: "words", formattedText: "", language: "en" }), 600);
      }), undefined);
      parts.forEach((clip, index) => queue.add(index, clip));
      // The last part has been stuck for 20 s when the key is released.
      await vi.advanceTimersByTimeAsync(13 * 600 + 20_000);
      const releasedAt = Date.now();
      const settled = queue.settle(parts.length, { ...tail, durationSeconds: 300 }, tail, false).then((outcome) => ({ outcome, waitedMs: Date.now() - releasedAt }));
      await vi.advanceTimersByTimeAsync(400_000);
      const { outcome, waitedMs } = await settled;
      expect(outcome).toHaveProperty("fallback");
      expect(waitedMs).toBeLessThan(5_000);
    } finally {
      vi.useRealTimers();
    }
  });
});
