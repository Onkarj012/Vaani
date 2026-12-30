import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { InjectionOptions, InjectionTarget } from "@main/injection";
import { DEFAULT_SETTINGS } from "@shared/defaults";
import { pcmToAudioClip } from "@shared/pcmUtils";
import type { AudioClip, InjectionResult, Settings } from "@shared/types";

let field = "";

vi.mock("@main/nativeBridge", () => ({
  nativeBridge: {
    getFocusedValue: () => field,
    getFocusedSelection: () => ({ location: field.length, length: 0 }),
    getFocusedElementIdentity: () => "field",
  },
}));

const { DictationService } = await import("@main/dictation");
const { DictationTraceStore } = await import("@main/store/dictationTrace");

const SAMPLE_RATE = 16_000;
const WARM_UP_RUNS = 5;
const TIMED_RUNS = 15;
// Each fake service takes this long, so an extra or repeated request shows up in the number.
const SERVICE_DELAY_MS = 40;
const SENTENCE = "The quick brown fox jumps over the lazy dog.";

const CASES = [
  { name: "Short dictation (5 s)", seconds: 5, sentences: 1 },
  { name: "Long dictation (60 s)", seconds: 60, sentences: 15 },
];

// Loud and quiet stretches like speech. The fake service never listens, so the words do not matter.
function speechLikeClip(seconds: number): AudioClip {
  const samples = new Float32Array(seconds * SAMPLE_RATE).map((_, index) => {
    const time = index / SAMPLE_RATE;
    const loudness = Math.max(0, Math.sin(2 * Math.PI * 1.5 * time)) * 0.3;
    return loudness * Math.sin(2 * Math.PI * 180 * time);
  });
  return pcmToAudioClip(samples, SAMPLE_RATE);
}

const settings: Settings = {
  ...DEFAULT_SETTINGS,
  providerApiKeys: [
    { providerId: "groq", key: "fake" },
    { providerId: "openrouter", key: "fake" },
  ],
};

function mockServices(transcript: string): () => number {
  let requests = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit): Promise<Response> => {
    // Connection warm-ups are not part of the work being counted.
    if (init?.method === "HEAD" || init?.method === "OPTIONS") return new Response(null);
    requests += 1;
    await new Promise((done) => setTimeout(done, SERVICE_DELAY_MS));
    if (url.endsWith("/audio/transcriptions")) {
      return Response.json({ text: transcript, language: "english", segments: [{ avg_logprob: -0.1, compression_ratio: 1.2, no_speech_prob: 0.01 }] });
    }
    if (url.endsWith("/chat/completions")) {
      const { messages } = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      const text = (messages.at(-1)?.content ?? "").replace(/<\/?transcript>/g, "").trim();
      return Response.json({ choices: [{ message: { content: text } }] });
    }
    throw new Error(`Unexpected request to ${url}`);
  });
  return () => requests;
}

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;

for (const { name, seconds, sentences } of CASES) {
  it(name, async () => {
    const folder = mkdtempSync(join(tmpdir(), "vaani-speed-"));
    const transcript = Array(sentences).fill(SENTENCE).join(" ");
    const clip = speechLikeClip(seconds);
    const requestCount = mockServices(transcript);
    let textArrivedAt = 0;
    const nothing = (): void => {};
    const overlay = new Proxy({}, { get: () => nothing });
    const service = new DictationService(
      { webContents: { send: nothing } } as never,
      { get: () => settings, update: () => settings } as never,
      { append: async () => {}, updateById: async () => {}, getById: async () => undefined, getLatest: async () => undefined } as never,
      nothing,
      overlay as never,
      {
        recorder: { isReady: () => true, startRecording: () => true, stopRecording: () => true },
        injector: {
          inject: async (text: string, _target?: InjectionTarget, options?: InjectionOptions): Promise<InjectionResult> => {
            options?.onDispatch?.();
            field += text;
            textArrivedAt = performance.now();
            return { success: true, method: "ax" };
          },
        },
        appDetector: { getContext: () => ({ appBundleId: "com.apple.TextEdit", appName: "TextEdit", context: "default" }) },
        traces: new DictationTraceStore(join(folder, "traces.json")),
        getMicrophonePermission: () => "granted",
      },
    );

    const times: number[] = [];
    try {
      for (let run = 0; run < WARM_UP_RUNS + TIMED_RUNS; run += 1) {
        field = "";
        service.beginHotkeySession();
        const { sessionId } = service.getState() as { sessionId: string };
        service.reportRecorderStarted(sessionId);
        await new Promise((done) => setTimeout(done, 5));
        const releasedAt = performance.now();
        service.endHotkeySession();
        await service.submitAudioClip({ sessionId, clip });
        expect(field.trim()).toBe(transcript);
        if (run >= WARM_UP_RUNS) times.push(textArrivedAt - releasedAt);
      }
    } finally {
      vi.unstubAllGlobals();
      rmSync(folder, { recursive: true, force: true });
    }

    const requests = requestCount() / (WARM_UP_RUNS + TIMED_RUNS);
    console.log(name, { median: median(times).toFixed(1), min: Math.min(...times).toFixed(1), max: Math.max(...times).toFixed(1), requests });
    if (process.env.SPEED_OUTPUT) writeFileSync(join(process.env.SPEED_OUTPUT, `${seconds}.json`), JSON.stringify({ name, times, requests }));
  });
}
