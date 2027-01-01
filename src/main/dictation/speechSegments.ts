import type { AudioClip, TranscriptionResult } from "@shared/types";

// Wait limit after release: about twice the time the missing audio should take at the slowest rate a finished part
// has shown, and never more than the whole recording should take.
const WAIT_BASE_MS = 1_500;
const WAIT_MIN_MS_PER_AUDIO_SECOND = 20;
// Used when no part has finished. Matches the upload time the Groq request timeout allows.
const WAIT_MAX_MS_PER_AUDIO_SECOND = 200;

// Each part is resampled on its own, so the parts may differ from the whole by a few samples.
const COVERAGE_TOLERANCE_SECONDS = 0.05;

/** Transcribes one part. Returns null when the part failed or its text must not be used. */
export type SpeechPartTranscriber = (clip: AudioClip, signal: AbortSignal) => Promise<TranscriptionResult | null>;
export type SpeechSegmentOutcome =
  | { results: TranscriptionResult[]; durationsSeconds: number[] }
  | { fallback: string };

interface PartRun {
  // Dropped once the part is transcribed, so a long dictation does not hold every segment's audio until release.
  clip: AudioClip | null;
  durationSeconds: number;
  startedAt: number | null;
  finishedAt: number | null;
  result: TranscriptionResult | null;
  done: Promise<void>;
  // Aborted when a longer part that holds this audio replaces it.
  replaced: AbortController;
}

function createRun(clip: AudioClip): PartRun {
  // Counted from the samples, so a wrong duration cannot hide missing audio.
  return { clip, durationSeconds: clipSeconds(clip), startedAt: null, finishedAt: null, result: null, done: Promise.resolve(), replaced: new AbortController() };
}

/**
 * Transcribes a dictation's segments one at a time while the user is still speaking, then the tail at release.
 * Any failure, mismatch, cancel or slow wait gives a fallback reason, and the caller sends the whole recording as today.
 */
export class SpeechSegmentQueue {
  private readonly controller = new AbortController();
  private readonly runs: PartRun[] = [];
  private queue: Promise<void> = Promise.resolve();
  private failure: string | null = null;
  private language: string | null = null;
  private readonly detach: () => void;
  // Settles on the first failure, so release does not wait for parts whose text will not be used.
  private readonly failed: Promise<void>;
  private reportFailed: () => void = () => undefined;

  constructor(
    private readonly transcribe: SpeechPartTranscriber,
    parentSignal: AbortSignal | undefined,
    private readonly now: () => number = Date.now,
  ) {
    this.failed = new Promise((done) => { this.reportFailed = done; });
    const onAbort = () => this.cancel("cancelled");
    if (parentSignal?.aborted) this.cancel("cancelled");
    else parentSignal?.addEventListener("abort", onAbort, { once: true });
    this.detach = () => parentSignal?.removeEventListener("abort", onAbort);
  }

  get segmentCount(): number {
    return this.runs.length;
  }

  add(index: number, clip: AudioClip): void {
    if (this.failure) return;
    if (index !== this.runs.length) {
      this.fail(`segment ${index} arrived when ${this.runs.length} was expected`);
      return;
    }
    const run = createRun(clip);
    this.queue = this.queue.then(() => this.runPart(run));
    run.done = this.queue;
    this.runs.push(run);
  }

  cancel(reason: string): void {
    this.fail(reason);
    this.controller.abort(reason);
    this.detach?.();
  }

  /**
   * Waits for the segments and the last part, which starts now, within the wait budget.
   * joinTail: the tail may hold little or no speech. On its own that makes speech models invent words and can hide a soft
   * one, so it is transcribed again together with the segment before it, cut from the whole recording.
   */
  async settle(expectedCount: number, whole: AudioClip, tailClip: AudioClip, joinTail: boolean): Promise<SpeechSegmentOutcome> {
    if (expectedCount !== this.runs.length) this.fail(`the recorder cut ${expectedCount} segments and ${this.runs.length} arrived`);
    const covered = this.runs.reduce((sum, run) => sum + run.durationSeconds, clipSeconds(tailClip));
    const wholeSeconds = clipSeconds(whole);
    if (Math.abs(covered - wholeSeconds) > COVERAGE_TOLERANCE_SECONDS) this.fail(`the parts cover ${covered.toFixed(2)} s of a ${wholeSeconds.toFixed(2)} s recording`);
    if (joinTail && this.runs.length === 1) this.fail("the tail must be joined to the only segment, so the last part would be the whole recording");
    if (this.failure) {
      this.cancel(this.failure);
      return { fallback: this.failure };
    }
    const replaced = joinTail ? this.runs.at(-1) : undefined;
    replaced?.replaced.abort("replaced");
    const last = createRun(replaced ? endOfClip(whole, replaced.durationSeconds + clipSeconds(tailClip)) : tailClip);
    const unfinished = this.runs.filter((run) => run !== replaced && run.finishedAt === null);
    const budgetMs = this.waitBudgetMs(unfinished.reduce((sum, run) => sum + run.durationSeconds, last.durationSeconds), wholeSeconds);
    last.done = this.runPart(last);
    const parts = [...this.runs.filter((run) => run !== replaced), last];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      Promise.all(parts.map((part) => part.done)).then(() => false),
      this.failed.then(() => false),
      new Promise<boolean>((done) => { timer = setTimeout(() => done(true), budgetMs); }),
    ]);
    clearTimeout(timer);
    if (timedOut) this.fail(`segments were still running after ${Math.round(budgetMs)} ms`);
    if (this.failure) {
      this.cancel(this.failure);
      return { fallback: this.failure };
    }
    this.detach();
    return { results: parts.map((part) => part.result!), durationsSeconds: parts.map((part) => part.durationSeconds) };
  }

  private async runPart(run: PartRun): Promise<void> {
    const clip = run.clip;
    run.clip = null;
    if (this.failure || run.replaced.signal.aborted || !clip) return;
    run.startedAt = this.now();
    try {
      run.result = await this.transcribe(clip, AbortSignal.any([this.controller.signal, run.replaced.signal]));
    } catch {
      run.result = null;
    }
    run.finishedAt = this.now();
    if (run.replaced.signal.aborted) return;
    if (!run.result) this.fail("a part failed or looked unreliable");
    else if (run.result.detectedLanguage) {
      this.language ??= run.result.detectedLanguage;
      if (run.result.detectedLanguage !== this.language) this.fail("parts detected different languages");
    }
  }

  private fail(reason: string): void {
    this.failure ??= reason;
    this.reportFailed();
  }

  private waitBudgetMs(missingSeconds: number, recordingSeconds: number): number {
    const rates = this.runs.flatMap((run) => run.startedAt !== null && run.finishedAt !== null && run.result ? [(run.finishedAt - run.startedAt) / Math.max(1, run.durationSeconds)] : []);
    const rate = rates.length === 0 ? WAIT_MAX_MS_PER_AUDIO_SECOND : Math.min(WAIT_MAX_MS_PER_AUDIO_SECOND, Math.max(WAIT_MIN_MS_PER_AUDIO_SECOND, ...rates));
    return WAIT_BASE_MS + rate * Math.min(2 * missingSeconds, recordingSeconds);
  }
}

function clipSeconds(clip: AudioClip): number {
  return clip.pcmData.length / clip.sampleRate;
}

function endOfClip(clip: AudioClip, seconds: number): AudioClip {
  const pcmData = clip.pcmData.slice(Math.max(0, clip.pcmData.length - Math.round(seconds * clip.sampleRate)));
  const frames = Math.ceil((clip.rmsFrames.length * pcmData.length) / Math.max(1, clip.pcmData.length));
  return { ...clip, pcmData, durationSeconds: pcmData.length / clip.sampleRate, rmsFrames: clip.rmsFrames.slice(clip.rmsFrames.length - frames) };
}
