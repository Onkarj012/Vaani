import type { AudioClip, TranscriptionResult } from "@shared/types";

// Segments still running at release may make the user wait at most this long: an estimate of how long the
// whole recording would take, from the slowest audio-seconds rate this dictation's requests have shown.
const WAIT_BASE_MS = 1_500;
const WAIT_MIN_MS_PER_AUDIO_SECOND = 20;

// A tail is "quiet-tail" when the recorder found nothing in it above its pause level.
export type SpeechPart = "segment" | "tail" | "quiet-tail";
/** Transcribes one part. Returns null when the part failed or its text must not be used. */
export type SpeechPartTranscriber = (clip: AudioClip, signal: AbortSignal, part: SpeechPart) => Promise<TranscriptionResult | null>;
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
    const run: PartRun = { clip, durationSeconds: clip.durationSeconds, startedAt: null, finishedAt: null, result: null, done: Promise.resolve() };
    this.queue = this.queue.then(() => this.runPart(run, "segment"));
    run.done = this.queue;
    this.runs.push(run);
  }

  cancel(reason: string): void {
    this.fail(reason);
    this.controller.abort(reason);
    this.detach?.();
  }

  /** Waits for the segments and the tail, which starts now, within the wait budget. */
  async settle(expectedCount: number, recordingSeconds: number, tailClip: AudioClip, tailQuiet: boolean): Promise<SpeechSegmentOutcome> {
    if (expectedCount !== this.runs.length) this.fail(`the recorder cut ${expectedCount} segments and ${this.runs.length} arrived`);
    if (this.failure) {
      this.cancel(this.failure);
      return { fallback: this.failure };
    }
    const budgetMs = this.waitBudgetMs(recordingSeconds);
    const tail: PartRun = { clip: tailClip, durationSeconds: tailClip.durationSeconds, startedAt: null, finishedAt: null, result: null, done: Promise.resolve() };
    tail.done = this.runPart(tail, tailQuiet ? "quiet-tail" : "tail");
    const parts = [...this.runs, tail];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      Promise.all(parts.map((part) => part.done)).then(() => false),
      this.failed.then(() => false),
      new Promise<boolean>((done) => { timer = setTimeout(() => done(true), budgetMs); }),
    ]);
    clearTimeout(timer);
    if (timedOut) this.fail(`segments were still running after ${Math.round(budgetMs)} ms, the expected time for the whole recording`);
    const languages = new Set(parts.map((part) => part.result?.detectedLanguage).filter(Boolean));
    if (languages.size > 1) this.fail("segments detected different languages");
    if (this.failure) {
      this.cancel(this.failure);
      return { fallback: this.failure };
    }
    this.detach();
    return { results: parts.map((part) => part.result!), durationsSeconds: parts.map((part) => part.durationSeconds) };
  }

  private async runPart(run: PartRun, part: SpeechPart): Promise<void> {
    const clip = run.clip;
    run.clip = null;
    if (this.failure || !clip) return;
    run.startedAt = this.now();
    try {
      run.result = await this.transcribe(clip, this.controller.signal, part);
    } catch {
      run.result = null;
    }
    run.finishedAt = this.now();
    if (!run.result) this.fail(`a ${part} failed or looked unreliable`);
  }

  private fail(reason: string): void {
    this.failure ??= reason;
    this.reportFailed();
  }

  private waitBudgetMs(recordingSeconds: number): number {
    const now = this.now();
    let rate = WAIT_MIN_MS_PER_AUDIO_SECOND;
    for (const run of this.runs) {
      if (run.startedAt === null) continue;
      // A running segment's age so far is a lower bound on its rate.
      rate = Math.max(rate, ((run.finishedAt ?? now) - run.startedAt) / Math.max(1, run.durationSeconds));
    }
    return WAIT_BASE_MS + rate * recordingSeconds;
  }
}
