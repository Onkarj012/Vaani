export const LIVE_MIN_SPEECH_MS = 1_200;
export const LIVE_PAUSE_COMMIT_MS = 650;
export const LIVE_MAX_SEGMENT_MS = 12_000;
export const LIVE_LONG_PAUSE_COMMIT_MS = 250;
export const LIVE_HARD_SPLIT_MS = 15_000;
export const LIVE_TRAIL_KEEP_MS = 120;

const DEFAULT_SILENCE_THRESHOLD = 0.005;
const PRE_SPEECH_LEAD_MS = 250;
const MIN_FLUSH_SPEECH_MS = 100;
const MAX_ADAPTIVE_NOISE_RMS = 0.025;
const MAX_EFFECTIVE_THRESHOLD = 0.05;

export interface LiveAudioSegmenterOptions {
  sampleRate: number;
  silenceThreshold?: number;
}

/**
 * Splits a continuous 16 kHz PCM stream into sentence-sized segments at natural
 * pause boundaries while keeping an adaptive noise-floor estimate.
 */
export class LiveAudioSegmenter {
  private readonly sampleRate: number;
  private readonly baseThreshold: number;
  private frames: Float32Array[] = [];
  private totalSamples = 0;
  private speechMs = 0;
  private quietMs = 0;
  private speechStarted = false;
  private lastSpeechSampleEnd = 0;
  private noiseFloor = 0;
  private speechLevel = 0;

  constructor(options: LiveAudioSegmenterOptions) {
    this.sampleRate = Math.max(1, options.sampleRate);
    this.baseThreshold = options.silenceThreshold ?? DEFAULT_SILENCE_THRESHOLD;
  }

  /**
   * Pushes one PCM frame and its RMS energy. Returns a completed segment when
   * speech reaches a commit pause (or max segment length), otherwise null.
   */
  pushFrame(samples: Float32Array, rms: number): Float32Array | null {
    if (samples.length === 0) {
      return null;
    }

    const effectiveRms = Number.isFinite(rms) && rms >= 0 ? rms : computeRms(samples);
    const frameMs = (samples.length / this.sampleRate) * 1000;
    const threshold = this.currentThreshold();
    const isVoiced = effectiveRms >= threshold;

    this.updateNoiseFloor(effectiveRms);

    const frameCopy = samples.slice();
    this.frames.push(frameCopy);
    this.totalSamples += frameCopy.length;

    if (isVoiced) {
      this.speechStarted = true;
      this.speechMs += frameMs;
      this.quietMs = 0;
      this.lastSpeechSampleEnd = this.totalSamples;
      this.speechLevel = this.speechLevel === 0
        ? effectiveRms
        : this.speechLevel + (effectiveRms - this.speechLevel) * 0.15;
    } else if (!this.speechStarted) {
      this.trimFrontToMaxSamples(this.msToSamples(PRE_SPEECH_LEAD_MS));
      return null;
    } else {
      this.quietMs += frameMs;
      if (this.speechMs < MIN_FLUSH_SPEECH_MS && this.quietMs >= LIVE_PAUSE_COMMIT_MS) {
        // Drop brief pre-speech noise blips so they don't count toward a future sentence.
        this.resetSegmentBufferKeepingLead();
        return null;
      }
    }

    if (!this.speechStarted || this.speechMs < LIVE_MIN_SPEECH_MS) {
      return null;
    }

    const segmentDurationMs = (this.totalSamples / this.sampleRate) * 1000;
    const shouldCommitPause = this.quietMs >= LIVE_PAUSE_COMMIT_MS;
    const shouldCommitLongPause = segmentDurationMs >= LIVE_MAX_SEGMENT_MS && this.quietMs >= LIVE_LONG_PAUSE_COMMIT_MS;
    const shouldHardSplit = segmentDurationMs >= LIVE_HARD_SPLIT_MS;

    if (!shouldCommitPause && !shouldCommitLongPause && !shouldHardSplit) {
      return null;
    }

    const trailKeepSamples = this.msToSamples(LIVE_TRAIL_KEEP_MS);
    const cutSamples = shouldHardSplit && this.quietMs < LIVE_LONG_PAUSE_COMMIT_MS
      ? this.totalSamples
      : Math.min(this.totalSamples, this.lastSpeechSampleEnd + trailKeepSamples);

    const segment = this.takeMergedPrefix(cutSamples);
    this.resetSegmentBuffer();
    return segment.length > 0 ? segment : null;
  }

  /**
   * Flushes any uncommitted remaining samples when recording stops, or returns
   * null if no new speech occurred since the last commit.
   */
  flushRemaining(): Float32Array | null {
    if (!this.speechStarted || this.speechMs < MIN_FLUSH_SPEECH_MS || this.lastSpeechSampleEnd === 0) {
      this.resetSegmentBuffer();
      return null;
    }

    const trailKeepSamples = this.msToSamples(LIVE_TRAIL_KEEP_MS);
    const cutSamples = Math.min(this.totalSamples, this.lastSpeechSampleEnd + trailKeepSamples);
    const segment = this.takeMergedPrefix(cutSamples);
    this.resetSegmentBuffer();
    return segment.length > 0 ? segment : null;
  }

  reset(): void {
    this.resetSegmentBuffer();
    this.noiseFloor = 0;
    this.speechLevel = 0;
  }

  private currentThreshold(): number {
    if (this.noiseFloor <= 0) {
      return this.baseThreshold;
    }
    return Math.min(MAX_EFFECTIVE_THRESHOLD, Math.max(this.baseThreshold, this.noiseFloor * 1.6 + 0.001));
  }

  private updateNoiseFloor(rms: number): void {
    if (rms > MAX_ADAPTIVE_NOISE_RMS) {
      return;
    }
    const isInitialAdaptation = !this.speechStarted || this.speechMs < 150;
    const isQuietRelativeToSpeech = this.speechLevel > 0 && rms <= this.speechLevel * 0.35;
    if (!isInitialAdaptation && !isQuietRelativeToSpeech) {
      return;
    }

    if (rms < this.noiseFloor) {
      this.noiseFloor = this.noiseFloor * 0.75 + rms * 0.25;
      return;
    }

    const alpha = isQuietRelativeToSpeech ? 0.35 : 0.2;
    this.noiseFloor += (rms - this.noiseFloor) * alpha;
  }

  private resetSegmentBuffer(): void {
    this.frames = [];
    this.totalSamples = 0;
    this.speechMs = 0;
    this.quietMs = 0;
    this.speechStarted = false;
    this.lastSpeechSampleEnd = 0;
  }

  private resetSegmentBufferKeepingLead(): void {
    this.speechMs = 0;
    this.quietMs = 0;
    this.speechStarted = false;
    this.lastSpeechSampleEnd = 0;
    this.trimFrontToMaxSamples(this.msToSamples(PRE_SPEECH_LEAD_MS));
  }

  private trimFrontToMaxSamples(maxSamples: number): void {
    while (this.totalSamples > maxSamples && this.frames.length > 0) {
      const oldest = this.frames[0];
      if (!oldest) break;
      const excess = this.totalSamples - maxSamples;
      if (oldest.length <= excess) {
        this.frames.shift();
        this.totalSamples -= oldest.length;
      } else {
        this.frames[0] = oldest.slice(excess);
        this.totalSamples -= excess;
      }
    }
  }

  private takeMergedPrefix(sampleCount: number): Float32Array {
    const count = Math.max(0, Math.min(sampleCount, this.totalSamples));
    const output = new Float32Array(count);
    let offset = 0;
    for (const frame of this.frames) {
      if (offset >= count) break;
      const remaining = count - offset;
      if (frame.length <= remaining) {
        output.set(frame, offset);
        offset += frame.length;
      } else {
        output.set(frame.subarray(0, remaining), offset);
        offset += remaining;
      }
    }
    return output;
  }

  private msToSamples(ms: number): number {
    return Math.max(0, Math.round((this.sampleRate * ms) / 1000));
  }
}

function computeRms(frame: Float32Array): number {
  if (frame.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < frame.length; index += 1) {
    const sample = frame[index] ?? 0;
    sum += sample * sample;
  }
  return Math.sqrt(sum / frame.length);
}
