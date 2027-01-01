import { describe, expect, it } from "vitest";
import { SEGMENT_MAX_SECONDS, SEGMENT_MIN_SECONDS, SpeechSegmenter } from "@shared/speechSegmenter";

const RATE = 16_000;

// Speech is a loud tone, a pause is quiet noise. Each part is [seconds, kind].
function recording(parts: [number, "speech" | "pause"][], noise = 0.001): Float32Array {
  const total = parts.reduce((sum, [seconds]) => sum + Math.round(seconds * RATE), 0);
  const samples = new Float32Array(total);
  let offset = 0;
  let seed = 7;
  for (const [seconds, kind] of parts) {
    const count = Math.round(seconds * RATE);
    for (let index = 0; index < count; index += 1) {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      const hiss = ((seed / 2_147_483_648) * 2 - 1) * noise;
      const tone = kind === "speech" ? 0.2 * Math.sin((2 * Math.PI * 180 * (offset + index)) / RATE) : 0;
      samples[offset + index] = tone + hiss;
    }
    offset += count;
  }
  return samples;
}

function sentences(totalSeconds: number, speechSeconds: number, pauseSeconds: number): [number, "speech" | "pause"][] {
  const parts: [number, "speech" | "pause"][] = [];
  for (let at = 0; at < totalSeconds; at += speechSeconds + pauseSeconds) parts.push([speechSeconds, "speech"], [pauseSeconds, "pause"]);
  return parts;
}

// Feeds the recording in worklet-sized chunks, like the recorder does.
function run(samples: Float32Array, chunk = 128) {
  const segmenter = new SpeechSegmenter(RATE);
  const segments: Float32Array[] = [];
  for (let offset = 0; offset < samples.length; offset += chunk) {
    const segment = segmenter.push(samples.slice(offset, offset + chunk));
    if (segment) segments.push(segment);
  }
  const finished = segmenter.finish();
  return { segments, tail: finished?.tail ?? null, quiet: finished?.quiet ?? null, count: segmenter.segmentCount };
}

function joined(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

describe("SpeechSegmenter", () => {
  it("cuts inside real pauses after the minimum length, and segments plus tail hold every sample once", () => {
    const input = recording(sentences(70, 4.5, 0.8));
    const { segments, tail } = run(input);
    expect(segments.length).toBeGreaterThanOrEqual(2);
    for (const segment of segments) {
      expect(segment.length / RATE).toBeGreaterThanOrEqual(SEGMENT_MIN_SECONDS);
      expect(segment.length / RATE).toBeLessThanOrEqual(SEGMENT_MAX_SECONDS);
      // The last 100 ms before a cut is pause, not speech.
      const end = segment.subarray(segment.length - 1_600);
      expect(Math.max(...end.map(Math.abs))).toBeLessThan(0.01);
    }
    expect(tail).not.toBeNull();
    expect(joined([...segments, tail!])).toEqual(input);
  });

  it("marks the tail quiet only when the recording ends inside the pause of the last cut", () => {
    expect(run(recording([[24, "speech"], [0.9, "pause"]])).quiet).toBe(true);
    expect(run(recording([[24, "speech"], [0.9, "pause"], [1, "speech"]])).quiet).toBe(false);
  });

  it("marks the tail quiet when a long closing pause holds only a click or a short noise", () => {
    const talk = sentences(21, 4.5, 0.8);
    for (const noiseSeconds of [0.02, 0.5]) {
      expect(run(recording([...talk, [1, "pause"], [noiseSeconds, "speech"], [8, "pause"]])).quiet).toBe(true);
    }
    expect(run(recording([...talk, [1, "pause"], [1.5, "speech"], [6, "pause"]])).quiet).toBe(false);
  });

  it.each([0.001, 0.008, 0.02])("keeps a long closing pause quiet over steady background noise (%s)", (noise) => {
    const talk = sentences(21, 4.5, 0.8);
    const finished = run(recording([...talk, [1, "pause"], [0.02, "speech"], [14, "pause"]], noise));
    expect(finished.count).toBe(1);
    expect(finished.quiet).toBe(true);
  });

  it("does not cut a recording shorter than the first cut", () => {
    const { segments, tail, count } = run(recording(sentences(15, 4.5, 0.8)));
    expect(segments).toEqual([]);
    expect(count).toBe(0);
    expect(tail).toBeNull();
  });

  it("ignores pauses shorter than a real pause and stops cutting when none comes by the maximum", () => {
    const { segments, tail } = run(recording(sentences(60, 3, 0.2)));
    expect(segments).toEqual([]);
    expect(tail).toBeNull();
  });

  it("stops cutting for the rest of the recording once a segment found no pause", () => {
    // A good pause at 24 s, then 30 s without one, then good pauses again.
    const parts: [number, "speech" | "pause"][] = [[24, "speech"], [0.8, "pause"], [30, "speech"], ...sentences(40, 4.5, 0.8)];
    const { segments, tail } = run(recording(parts));
    expect(segments).toHaveLength(1);
    expect(tail).toBeNull();
  });

  it("finds pauses under steady background noise", () => {
    const { segments, tail } = run(recording(sentences(50, 4.5, 0.8), 0.015));
    expect(segments.length).toBeGreaterThanOrEqual(1);
    expect(tail).not.toBeNull();
  });

  it("never cuts noise loud enough to hide the pauses", () => {
    const { segments, tail } = run(recording(sentences(50, 4.5, 0.8), 0.25));
    expect(segments).toEqual([]);
    expect(tail).toBeNull();
  });
});
