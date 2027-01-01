import { STOP_QUIET_MAX_RMS, STOP_QUIET_RMS } from "./recorderTail";

// A segment closes at the first real pause once it holds this much audio.
export const SEGMENT_MIN_SECONDS = 20;
// With no real pause by this length, cutting stops for the rest of the recording and the whole clip is sent as today.
export const SEGMENT_MAX_SECONDS = 28;
// Shortest quiet run that counts as a pause between phrases. The cut goes in its middle, so both sides keep silence.
export const SEGMENT_PAUSE_MS = 500;
// A tail with less sound than this above the pause level counts as quiet, so a click or a cough is not taken for speech.
export const TAIL_MIN_LOUD_MS = 1_000;
const FRAME_MS = 20;
// The quiet level follows the last 10 s of audio, so steady background noise raises it.
const NOISE_WINDOW_FRAMES = 500;
const NOISE_UPDATE_FRAMES = 50;

/**
 * Cuts a recording in progress at real pauses into segments of about 20 to 28 s.
 * Segments and the tail together hold every input sample once, in order.
 * The pause-gated cutting follows PR #74's live segmenter. The quiet level follows the stop tail's rule (quietThresholdFromNoise).
 */
export class SpeechSegmenter {
  private readonly frameSamples: number;
  private readonly pauseFrames: number;
  private readonly minSamples: number;
  private readonly maxSamples: number;
  // Samples since the last cut. They are the recorder's own chunk copies, so nothing is copied until a cut.
  private chunks: Float32Array[] = [];
  private pendingSamples = 0;
  private frameSum = 0;
  private frameFill = 0;
  private readonly recentRms: number[] = [];
  private framesSinceUpdate = 0;
  private threshold = STOP_QUIET_RMS;
  private quietFrames = 0;
  // Frames at or above the pause level since the last cut, counted before any gain.
  private loudFramesSinceCut = 0;
  // Pause level at the last cut. A long closing pause has no speech to compare with, so the moving level would fall and call room noise loud.
  private cutThreshold = 0;
  private stopped = false;
  private cuts = 0;

  constructor(sampleRate: number) {
    this.frameSamples = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
    this.pauseFrames = Math.ceil(SEGMENT_PAUSE_MS / FRAME_MS);
    this.minSamples = Math.round(sampleRate * SEGMENT_MIN_SECONDS);
    this.maxSamples = Math.round(sampleRate * SEGMENT_MAX_SECONDS);
  }

  get segmentCount(): number {
    return this.cuts;
  }

  /** Adds recorded samples. Returns the samples of a segment that just closed, or null. */
  push(samples: Float32Array): Float32Array | null {
    if (this.stopped || samples.length === 0) return null;
    this.chunks.push(samples);
    // Offset in pendingSamples where this chunk starts.
    const chunkStart = this.pendingSamples;
    this.pendingSamples += samples.length;
    let segment: Float32Array | null = null;
    let consumedBefore = chunkStart;
    for (let index = 0; index < samples.length; index += 1) {
      const sample = samples[index] ?? 0;
      this.frameSum += sample * sample;
      this.frameFill += 1;
      if (this.frameFill < this.frameSamples) continue;
      const frameEnd = consumedBefore + index + 1;
      const cut = this.endFrame(Math.sqrt(this.frameSum / this.frameFill), frameEnd);
      this.frameSum = 0;
      this.frameFill = 0;
      if (this.stopped) return null;
      if (cut !== null) {
        segment = this.takePrefix(cut);
        // Later frames in this chunk are counted from the new start.
        consumedBefore -= cut;
      }
    }
    return segment;
  }

  /**
   * The audio after the last cut, or null when no segment was cut or cutting stopped.
   * quiet means under TAIL_MIN_LOUD_MS of sound after the cut reached the pause level, so the tail may hold no speech.
   */
  finish(): { tail: Float32Array; quiet: boolean } | null {
    if (this.stopped || this.cuts === 0) {
      this.clear();
      return null;
    }
    const tail = this.takePrefix(this.pendingSamples);
    this.clear();
    return { tail, quiet: this.loudFramesSinceCut * FRAME_MS < TAIL_MIN_LOUD_MS };
  }

  // Returns the cut offset when this frame completes a pause in a long enough segment.
  private endFrame(rms: number, frameEnd: number): number | null {
    this.recentRms.push(rms);
    if (this.recentRms.length > NOISE_WINDOW_FRAMES) this.recentRms.shift();
    this.framesSinceUpdate += 1;
    if (this.framesSinceUpdate >= NOISE_UPDATE_FRAMES) {
      this.framesSinceUpdate = 0;
      this.threshold = pauseThreshold(this.recentRms);
    }
    this.quietFrames = rms < this.threshold ? this.quietFrames + 1 : 0;
    if (rms >= Math.max(this.threshold, this.cutThreshold)) this.loudFramesSinceCut += 1;
    const quietSamples = this.quietFrames * this.frameSamples;
    // The pause must start after the minimum length, so no segment is shorter than it.
    if (this.quietFrames >= this.pauseFrames && frameEnd - quietSamples >= this.minSamples) {
      this.quietFrames = 0;
      this.loudFramesSinceCut = 0;
      this.cutThreshold = this.threshold;
      this.cuts += 1;
      return frameEnd - Math.floor(quietSamples / 2);
    }
    if (frameEnd >= this.maxSamples) {
      this.stopped = true;
      this.clear();
    }
    return null;
  }

  private takePrefix(count: number): Float32Array {
    const out = new Float32Array(count);
    let filled = 0;
    while (filled < count) {
      const head = this.chunks[0];
      if (!head) break;
      const needed = count - filled;
      if (head.length <= needed) {
        out.set(head, filled);
        filled += head.length;
        this.chunks.shift();
      } else {
        out.set(head.subarray(0, needed), filled);
        this.chunks[0] = head.subarray(needed);
        filled += needed;
      }
    }
    this.pendingSamples -= filled;
    return out;
  }

  private clear(): void {
    this.chunks = [];
    this.pendingSamples = 0;
  }
}

// The stop tail's quiet rule, read from the quietest tenth instead of the quietest fifth,
// because speech can fill more than 80% of a 10 s window. 1.5x that floor, within the stop tail's bounds.
// When the quiet tenth is not well below the median there is no clear pause level, and only near-silence counts.
function pauseThreshold(frameRms: readonly number[]): number {
  const sorted = [...frameRms].sort((a, b) => a - b);
  const floor = sorted[Math.floor((sorted.length - 1) * 0.1)] ?? 0;
  const median = sorted[Math.floor((sorted.length - 1) * 0.5)] ?? 0;
  if (floor > median * 0.5) return STOP_QUIET_RMS;
  return Math.min(STOP_QUIET_MAX_RMS, Math.max(STOP_QUIET_RMS, floor * 1.5));
}
