import { describe, expect, it } from "vitest";
import {
  LIVE_HARD_SPLIT_MS,
  LIVE_MAX_SEGMENT_MS,
  LIVE_MIN_SPEECH_MS,
  LIVE_PAUSE_COMMIT_MS,
  LIVE_TRAIL_KEEP_MS,
  LiveAudioSegmenter,
} from "@shared/liveSegmenter";

const SAMPLE_RATE = 16_000;
const FRAME_MS = 20;
const FRAME_SAMPLES = Math.floor((SAMPLE_RATE * FRAME_MS) / 1000);

function makeTaggedFrame(tag: number, amplitude: number, length = FRAME_SAMPLES): { samples: Float32Array; rms: number } {
  const samples = new Float32Array(length);
  // Encode a deterministic sample value so tests can verify exact ordering and zero duplicates.
  samples.fill(amplitude);
  if (length > 0 && tag >= 0) {
    samples[0] = amplitude === 0 ? 0 : Math.sign(amplitude) * Math.min(1, Math.abs(amplitude) + tag * 1e-6);
  }
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i] ?? 0;
    sum += s * s;
  }
  return { samples, rms: Math.sqrt(sum / samples.length) };
}

function pushMs(
  segmenter: LiveAudioSegmenter,
  durationMs: number,
  amplitude: number,
  startTag = 0,
): { emitted: Float32Array[]; nextTag: number } {
  const frames = Math.round(durationMs / FRAME_MS);
  const emitted: Float32Array[] = [];
  let tag = startTag;
  for (let i = 0; i < frames; i += 1) {
    const { samples, rms } = makeTaggedFrame(tag++, amplitude);
    const segment = segmenter.pushFrame(samples, rms);
    if (segment) emitted.push(segment);
  }
  return { emitted, nextTag: tag };
}

describe("LiveAudioSegmenter", () => {
  it("returns null for silence-only input on pushFrame and flushRemaining", () => {
    const segmenter = new LiveAudioSegmenter({ sampleRate: SAMPLE_RATE });
    const { emitted } = pushMs(segmenter, 3_000, 0);
    expect(emitted).toHaveLength(0);
    expect(segmenter.flushRemaining()).toBeNull();
  });

  it("does not commit early when speech is shorter than LIVE_MIN_SPEECH_MS", () => {
    const segmenter = new LiveAudioSegmenter({ sampleRate: SAMPLE_RATE });
    const speech = pushMs(segmenter, LIVE_MIN_SPEECH_MS - 200, 0.08);
    expect(speech.emitted).toHaveLength(0);

    const pause = pushMs(segmenter, LIVE_PAUSE_COMMIT_MS + 200, 0, speech.nextTag);
    expect(pause.emitted).toHaveLength(0);

    // Stopping still flushes the short uncommitted utterance.
    const remaining = segmenter.flushRemaining();
    expect(remaining).not.toBeNull();
    expect((remaining?.length ?? 0) / SAMPLE_RATE * 1000).toBeGreaterThanOrEqual(LIVE_MIN_SPEECH_MS - 200);
    expect(segmenter.flushRemaining()).toBeNull();
  });

  it("commits cleanly once speech >= LIVE_MIN_SPEECH_MS and pause >= LIVE_PAUSE_COMMIT_MS", () => {
    const segmenter = new LiveAudioSegmenter({ sampleRate: SAMPLE_RATE });
    const speech = pushMs(segmenter, 1_500, 0.08);
    expect(speech.emitted).toHaveLength(0);

    const shortPause = pushMs(segmenter, 400, 0, speech.nextTag);
    expect(shortPause.emitted).toHaveLength(0);

    const finishPause = pushMs(segmenter, LIVE_PAUSE_COMMIT_MS - 400, 0, shortPause.nextTag);
    expect(finishPause.emitted).toHaveLength(1);

    const seg = finishPause.emitted[0]!;
    const expectedMinSamples = Math.round(((1_500 + LIVE_TRAIL_KEEP_MS) * SAMPLE_RATE) / 1000);
    expect(seg.length).toBe(expectedMinSamples);
    // Stopping immediately after a committed pause yields null.
    expect(segmenter.flushRemaining()).toBeNull();
  });

  it("produces non-overlapping segments across multi-sentence speech with zero duplicate samples", () => {
    const segmenter = new LiveAudioSegmenter({ sampleRate: SAMPLE_RATE });
    const segments: Float32Array[] = [];

    // Sentence 1: 1.4s voiced + 700ms pause (tags 1..105)
    let tag = 1;
    const s1 = pushMs(segmenter, 1_400, 0.08, tag);
    segments.push(...s1.emitted);
    const p1 = pushMs(segmenter, 700, 0, s1.nextTag);
    segments.push(...p1.emitted);
    tag = p1.nextTag;

    // Sentence 2: 1.6s voiced + 700ms pause
    const s2 = pushMs(segmenter, 1_600, 0.09, tag);
    segments.push(...s2.emitted);
    const p2 = pushMs(segmenter, 700, 0, s2.nextTag);
    segments.push(...p2.emitted);
    tag = p2.nextTag;

    // Sentence 3: 800ms voiced stopped mid-thought -> flushed
    const s3 = pushMs(segmenter, 800, 0.07, tag);
    segments.push(...s3.emitted);
    const tail = segmenter.flushRemaining();
    if (tail) segments.push(tail);

    expect(segments).toHaveLength(3);

    // Verify monotonic, non-overlapping frame tags across all 3 segments.
    const seenTags: number[] = [];
    for (const segment of segments) {
      for (let offset = 0; offset < segment.length; offset += FRAME_SAMPLES) {
        const sample0 = segment[offset] ?? 0;
        const abs = Math.abs(sample0);
        if (abs >= 0.06) {
          const base = abs >= 0.085 ? 0.09 : abs >= 0.075 ? 0.08 : 0.07;
          const decodedTag = Math.round((abs - base) * 1e6);
          seenTags.push(decodedTag);
        }
      }
    }

    expect(seenTags.length).toBeGreaterThan(0);
    for (let i = 1; i < seenTags.length; i += 1) {
      expect(seenTags[i]!).toBeGreaterThan(seenTags[i - 1]!);
    }
  });

  it("handles steady low background hum using adaptive noise-floor tracking", () => {
    const segmenter = new LiveAudioSegmenter({ sampleRate: SAMPLE_RATE, silenceThreshold: 0.005 });

    // 1.5s of steady 0.008 background hum alone must NOT commit or flush as speech.
    const humOnly = pushMs(segmenter, 1_500, 0.008);
    expect(humOnly.emitted).toHaveLength(0);
    expect(segmenter.flushRemaining()).toBeNull();

    // Now speak at 0.08 for 1.4s, then pause with 0.008 hum for 700ms -> should commit!
    const speech = pushMs(segmenter, 1_400, 0.08);
    expect(speech.emitted).toHaveLength(0);

    const pauseHum = pushMs(segmenter, 700, 0.008);
    expect(pauseHum.emitted).toHaveLength(1);
    expect(segmenter.flushRemaining()).toBeNull();
  });

  it("commits long segments at a brief 250ms pause after 12s and hard-splits at 15s", () => {
    const segmenter = new LiveAudioSegmenter({ sampleRate: SAMPLE_RATE });
    // Continuous 12.2s speech (no commit yet)
    const longSpeech = pushMs(segmenter, LIVE_MAX_SEGMENT_MS + 200, 0.08);
    expect(longSpeech.emitted).toHaveLength(0);

    // A brief 260ms pause now commits immediately without needing 650ms.
    const briefPause = pushMs(segmenter, 260, 0);
    expect(briefPause.emitted).toHaveLength(1);

    // Continuous uninterrupted speech for 15s hard-splits automatically within the last 400ms search window.
    const continuous = pushMs(segmenter, LIVE_HARD_SPLIT_MS, 0.08);
    expect(continuous.emitted).toHaveLength(1);
    const maxSamples = Math.round((LIVE_HARD_SPLIT_MS * SAMPLE_RATE) / 1000);
    const minSamples = Math.round(((LIVE_HARD_SPLIT_MS - 400) * SAMPLE_RATE) / 1000);
    expect(continuous.emitted[0]!.length).toBeGreaterThanOrEqual(minSamples);
    expect(continuous.emitted[0]!.length).toBeLessThanOrEqual(maxSamples);
  });

  it("hard-splits at the quietest 20ms frame in the last 400ms and carries remaining samples into the next segment", () => {
    const segmenter = new LiveAudioSegmenter({ sampleRate: SAMPLE_RATE });
    // 14.7s of steady voiced audio (735 frames)
    let tag = 1;
    const initial = pushMs(segmenter, 14_700, 0.08, tag);
    expect(initial.emitted).toHaveLength(0);
    tag = initial.nextTag;

    // 100ms more voiced audio -> 14.80s
    const preDip = pushMs(segmenter, 100, 0.08, tag);
    expect(preDip.emitted).toHaveLength(0);
    tag = preDip.nextTag;

    // 20ms quiet dip (0.01) right at 14.80..14.82s
    const dipFrame = makeTaggedFrame(tag++, 0.01);
    expect(segmenter.pushFrame(dipFrame.samples, dipFrame.rms)).toBeNull();

    // 180ms more voiced audio -> hits 15.00s hard-split!
    const postDip = pushMs(segmenter, 180, 0.08, tag);
    expect(postDip.emitted).toHaveLength(1);
    const firstSegment = postDip.emitted[0]!;
    // Cut right at end of the 20ms dip (14.82s = 237,120 samples).
    expect(firstSegment.length).toBe(Math.round(14.82 * SAMPLE_RATE));

    // Remaining 180ms was carried into the next segment and flushes cleanly with zero loss.
    const carried = segmenter.flushRemaining();
    expect(carried).not.toBeNull();
    expect(carried!.length).toBe(Math.round(0.18 * SAMPLE_RATE));
  });

  it("adapts noise floor to steady loud room noise up to 0.06 RMS without emitting 15s phantom segments", () => {
    const segmenter = new LiveAudioSegmenter({ sampleRate: SAMPLE_RATE, silenceThreshold: 0.005 });
    // 16s of steady 0.048 RMS background hum must never trigger speech commits or hard-splits.
    const loudHum = pushMs(segmenter, 16_000, 0.048);
    expect(loudHum.emitted).toHaveLength(0);
    expect(segmenter.flushRemaining()).toBeNull();

    // Real speech at 0.14 RMS above that loud room noise still commits cleanly when returning to 0.048 hum.
    const speech = pushMs(segmenter, 1_400, 0.14);
    expect(speech.emitted).toHaveLength(0);
    const pause = pushMs(segmenter, 700, 0.048);
    expect(pause.emitted).toHaveLength(1);
    expect(segmenter.flushRemaining()).toBeNull();
  });

  it("clears accumulated state on reset()", () => {
    const segmenter = new LiveAudioSegmenter({ sampleRate: SAMPLE_RATE });
    pushMs(segmenter, 1_000, 0.08);
    segmenter.reset();
    expect(segmenter.flushRemaining()).toBeNull();
  });
});
