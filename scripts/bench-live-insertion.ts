import { performance } from "node:perf_hooks";
import { LiveAudioSegmenter, LIVE_PAUSE_COMMIT_MS } from "../src/shared/liveSegmenter";
import { LiveInsertionQueue } from "../src/main/dictation/liveInsertionQueue";
import { pcmToAudioClip, TARGET_SAMPLE_RATE } from "../src/shared/pcmUtils";

const FRAME_MS = 20;
const FRAME_SAMPLES = Math.floor((TARGET_SAMPLE_RATE * FRAME_MS) / 1000);

const SIMULATED_STT_MS = 450;
const SIMULATED_CLEANUP_MS = 350;
const SIMULATED_INSERT_MS = 120;
const BATCH_POST_STOP_MS = 1_300;

interface ScriptedChunk {
  kind: "speech" | "pause";
  durationMs: number;
  sentenceIndex?: number;
}

const SENTENCES = [
  "Hello team, let's review the live insertion design.",
  "Each sentence commits automatically after a brief pause.",
  "That makes long dictations feel instant.",
] as const;

// 12.0s total:
// - 0.00s..3.00s: Sentence 1 (3.00s)
// - 3.00s..3.70s: Pause 1 (0.70s) -> commits at ~3.65s
// - 3.70s..7.00s: Sentence 2 (3.30s)
// - 7.00s..7.70s: Pause 2 (0.70s) -> commits at ~7.65s
// - 7.70s..11.80s: Sentence 3 (4.10s)
// - 11.80s..12.00s: Trailing silence before user stops at 12.00s
const TIMELINE_CHUNKS: ScriptedChunk[] = [
  { kind: "speech", durationMs: 3_000, sentenceIndex: 0 },
  { kind: "pause", durationMs: 700 },
  { kind: "speech", durationMs: 3_300, sentenceIndex: 1 },
  { kind: "pause", durationMs: 700 },
  { kind: "speech", durationMs: 4_100, sentenceIndex: 2 },
  { kind: "pause", durationMs: 200 },
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeSineFrame(sampleOffset: number, amplitude: number): { samples: Float32Array; rms: number } {
  const samples = new Float32Array(FRAME_SAMPLES);
  let sumSquares = 0;
  for (let i = 0; i < FRAME_SAMPLES; i += 1) {
    const phase = (2 * Math.PI * 440 * (sampleOffset + i)) / TARGET_SAMPLE_RATE;
    const sample = amplitude * Math.sin(phase);
    samples[i] = sample;
    sumSquares += sample * sample;
  }
  return { samples, rms: Math.sqrt(sumSquares / FRAME_SAMPLES) };
}

async function main(): Promise<void> {
  const segmenter = new LiveAudioSegmenter({ sampleRate: TARGET_SAMPLE_RATE });
  const events: Array<{ tSec: number; label: string }> = [];
  const pastedPieces: string[] = [];

  const startedAt = performance.now();
  const elapsedSec = () => (performance.now() - startedAt) / 1000;
  const logEvent = (label: string) => {
    events.push({ tSec: elapsedSec(), label });
  };

  let firstLiveInsertSec: number | null = null;
  let lastLiveInsertSec: number | null = null;

  const queue = new LiveInsertionQueue({
    canStillInsert: () => true,
    processSegment: async (_clip, segmentIndex) => {
      const sentence = SENTENCES[segmentIndex] ?? "";
      logEvent(`Segment ${segmentIndex} -> STT started`);
      await sleep(SIMULATED_STT_MS);
      logEvent(`Segment ${segmentIndex} -> STT done (${SIMULATED_STT_MS}ms), LLM cleanup started`);
      await sleep(SIMULATED_CLEANUP_MS);
      return {
        rawText: sentence.toLowerCase(),
        formattedText: sentence,
        cleanedText: sentence,
      };
    },
    injectSegment: async (text, needsLeadingSpace, segmentIndex) => {
      await sleep(SIMULATED_INSERT_MS);
      const inserted = `${needsLeadingSpace ? " " : ""}${text}`;
      pastedPieces.push(inserted);
      const t = elapsedSec();
      if (firstLiveInsertSec === null) firstLiveInsertSec = t;
      lastLiveInsertSec = t;
      logEvent(`Segment ${segmentIndex} -> INSERTED "${inserted}"`);
      return { success: true, method: "ax" };
    },
  });

  let nextSegmentIndex = 0;
  let sampleCursor = 0;
  let audioClockMs = 0;

  console.log("=== Vaani Live Progressive Insertion Benchmark (12.0s / 3 sentences) ===");
  console.log(`Config: sampleRate=${TARGET_SAMPLE_RATE}Hz, pauseCommit=${LIVE_PAUSE_COMMIT_MS}ms, STT=${SIMULATED_STT_MS}ms, cleanup=${SIMULATED_CLEANUP_MS}ms, insert=${SIMULATED_INSERT_MS}ms`);
  console.log("");

  for (const chunk of TIMELINE_CHUNKS) {
    const frameCount = Math.round(chunk.durationMs / FRAME_MS);
    const amplitude = chunk.kind === "speech" ? 0.11 : 0.002;
    for (let i = 0; i < frameCount; i += 1) {
      const { samples, rms } = makeSineFrame(sampleCursor, amplitude);
      sampleCursor += FRAME_SAMPLES;
      audioClockMs += FRAME_MS;

      const segment = segmenter.pushFrame(samples, rms);
      if (segment) {
        const idx = nextSegmentIndex++;
        logEvent(`Segment ${idx} committed by LiveAudioSegmenter (audio t=${(audioClockMs / 1000).toFixed(2)}s)`);
        queue.enqueue(idx, pcmToAudioClip(segment, TARGET_SAMPLE_RATE));
      }

      const targetWallMs = startedAt + audioClockMs;
      const waitMs = targetWallMs - performance.now();
      if (waitMs > 1) {
        await sleep(waitMs);
      }
    }
  }

  const stopTimeSec = elapsedSec();
  logEvent(`Recording stopped by user (audio t=${(audioClockMs / 1000).toFixed(2)}s)`);

  const remaining = segmenter.flushRemaining();
  const tailClip = remaining ? pcmToAudioClip(remaining, TARGET_SAMPLE_RATE) : null;
  if (tailClip) {
    logEvent(`Segment ${nextSegmentIndex} flushed on stop (remaining=${tailClip.durationSeconds.toFixed(2)}s)`);
  }

  const result = await queue.finish(tailClip);
  const liveEndSec = elapsedSec();

  // Compute equivalent Batch Mode timeline for the same 12.0s dictation.
  const batchStopSec = stopTimeSec;
  const batchFirstInsertSec = batchStopSec + BATCH_POST_STOP_MS / 1000;
  const expectedCombined = SENTENCES.join(" ");
  const pastedCombined = pastedPieces.join("");

  console.log("Timeline (wall-clock measured):");
  for (const event of events) {
    console.log(`  t=${event.tSec.toFixed(2).padStart(5)}s  ${event.label}`);
  }

  console.log("");
  console.log("Comparison:");
  console.log(`  Batch Mode:               first text at ~${batchFirstInsertSec.toFixed(2)}s (${(BATCH_POST_STOP_MS / 1000).toFixed(2)}s after 12.0s recording stops)`);
  console.log(`  Live Progressive Mode:    first text at  ${(firstLiveInsertSec ?? 0).toFixed(2)}s (while user is still speaking Sentence 2!)`);
  console.log(`  Live Final Sentence:      inserted at    ${(lastLiveInsertSec ?? liveEndSec).toFixed(2)}s (${((lastLiveInsertSec ?? liveEndSec) - stopTimeSec).toFixed(2)}s after stop)`);
  console.log(`  First-Text Latency Gain:  ${(batchFirstInsertSec - (firstLiveInsertSec ?? 0)).toFixed(2)}s faster to first visible text`);
  console.log(`  Combined Transcript Match: ${result.cleanedText === expectedCombined && pastedCombined === expectedCombined ? "100% MATCH" : "MISMATCH"}`);
  console.log(`  Combined Output:          "${result.cleanedText}"`);

  if (result.cleanedText !== expectedCombined || pastedCombined !== expectedCombined) {
    process.exitCode = 1;
  }
}

await main();
