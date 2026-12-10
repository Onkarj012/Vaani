import type { AudioClip, InjectionMethod } from "@shared/types";

export interface ProcessedLiveSegment {
  rawText: string;
  formattedText: string;
  cleanedText: string;
  detectedLanguage?: string | null;
  language?: string | null;
  skipped?: boolean;
}

export type LiveSegmentInjectionResult =
  | boolean
  | {
      success: boolean;
      method?: InjectionMethod | null;
    };

export interface LiveInsertionProgress {
  rawText: string;
  formattedText: string;
  cleanedText: string;
  insertedCount: number;
  detectedLanguage: string | null;
  language: string | null;
  lastInjectionMethod: InjectionMethod | null;
}

export interface LiveInsertionQueueOptions {
  processSegment: (clip: AudioClip, segmentIndex: number, signal: AbortSignal) => Promise<ProcessedLiveSegment | null>;
  injectSegment: (
    text: string,
    needsLeadingSpace: boolean,
    segmentIndex: number,
    signal: AbortSignal,
  ) => Promise<LiveSegmentInjectionResult>;
  canStillInsert: () => boolean;
  onSegmentInserted?: (progress: LiveInsertionProgress) => void;
  signal?: AbortSignal;
}

export interface LiveInsertionQueueResult {
  rawText: string;
  formattedText: string;
  cleanedText: string;
  insertedText: string;
  uninsertedText: string;
  uninsertedRawText: string;
  uninsertedFormattedText: string;
  insertedCount: number;
  failedCount: number;
  hasGap: boolean;
  focusLost: boolean;
  detectedLanguage: string | null;
  language: string | null;
  lastInjectionMethod: InjectionMethod | null;
}

interface SegmentWorkResult {
  ok: boolean;
  segment: ProcessedLiveSegment | null;
}

export function computeNeedsLeadingSpace(previousText: string | null, nextText: string): boolean {
  if (!previousText || previousText.length === 0 || nextText.length === 0) {
    return false;
  }
  if (/\s$/.test(previousText)) {
    return false;
  }
  if (/^[\s.,!?;:)\]}’”…]/.test(nextText)) {
    return false;
  }
  return true;
}

function appendSegmentText(acc: string, next: string): string {
  const trimmedNext = next.trim();
  if (!trimmedNext) return acc;
  if (!acc) return trimmedNext;
  return computeNeedsLeadingSpace(acc, trimmedNext)
    ? `${acc} ${trimmedNext}`
    : `${acc}${trimmedNext}`;
}

/**
 * Pipelines transcription/formatting across sentence segments in parallel while
 * serializing cursor insertion strictly in ascending segmentIndex order.
 */
export class LiveInsertionQueue {
  private readonly controller = new AbortController();
  private readonly segments = new Map<number, Promise<SegmentWorkResult>>();
  private readonly collected = new Map<number, ProcessedLiveSegment>();
  private readonly insertedIndices = new Set<number>();
  private maxEnqueuedIndex = -1;
  private nextInsertIndex = 0;
  private finishing = false;
  private cancelled = false;
  private hasGap = false;
  private focusLost = false;
  private insertedCount = 0;
  private failedCount = 0;
  private lastInsertedText: string | null = null;
  private lastInjectionMethod: InjectionMethod | null = null;
  private detectedLanguage: string | null = null;
  private language: string | null = null;
  private drainPromise: Promise<void> | null = null;
  private notifyWaiter: (() => void) | null = null;
  private resolveCancelWait: (() => void) | null = null;
  private readonly cancelPromise: Promise<void>;

  constructor(private readonly options: LiveInsertionQueueOptions) {
    this.cancelPromise = new Promise<void>((resolve) => {
      this.resolveCancelWait = resolve;
    });
    if (options.signal) {
      if (options.signal.aborted) {
        this.cancel();
      } else {
        options.signal.addEventListener("abort", () => this.cancel(), { once: true });
      }
    }
  }

  enqueue(segmentIndex: number, clip: AudioClip): void {
    if (this.cancelled || this.finishing || segmentIndex < 0 || !Number.isInteger(segmentIndex)) {
      return;
    }
    if (this.segments.has(segmentIndex)) {
      return;
    }

    this.maxEnqueuedIndex = Math.max(this.maxEnqueuedIndex, segmentIndex);
    const work = (async (): Promise<SegmentWorkResult> => {
      try {
        const segment = await this.options.processSegment(clip, segmentIndex, this.controller.signal);
        return { ok: true, segment };
      } catch {
        return { ok: false, segment: null };
      }
    })();
    this.segments.set(segmentIndex, work);
    this.ensureDrainRunning();
    this.wakeDrain();
  }

  hasContiguousSegments(expectedCount: number): boolean {
    if (!Number.isInteger(expectedCount) || expectedCount < 0) {
      return false;
    }
    for (let index = 0; index < expectedCount; index += 1) {
      if (!this.segments.has(index)) {
        return false;
      }
    }
    return true;
  }

  getInsertedCount(): number {
    return this.insertedCount;
  }

  async finish(finalTailClip: AudioClip | null, expectedCount?: number): Promise<LiveInsertionQueueResult> {
    if (!this.cancelled && !this.finishing) {
      const normalizedExpected = expectedCount !== undefined && Number.isInteger(expectedCount) && expectedCount >= 0
        ? expectedCount
        : undefined;
      const checkUpperBound = normalizedExpected ?? (this.maxEnqueuedIndex + 1);
      let missingCount = 0;
      for (let index = 0; index < checkUpperBound; index += 1) {
        if (!this.segments.has(index)) {
          missingCount += 1;
        }
      }
      if (missingCount > 0) {
        this.hasGap = true;
        this.failedCount += missingCount;
      }

      if (finalTailClip && finalTailClip.pcmData.length > 0) {
        const tailIndex = Math.max(checkUpperBound, this.maxEnqueuedIndex + 1);
        this.enqueue(tailIndex, finalTailClip);
      }
      this.finishing = true;
      this.ensureDrainRunning();
      this.wakeDrain();
    }

    if (this.drainPromise && !this.cancelled) {
      await Promise.race([this.drainPromise, this.cancelPromise]);
    }

    return this.buildResult();
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.controller.abort("cancelled");
    this.wakeDrain();
    this.resolveCancelWait?.();
  }

  private ensureDrainRunning(): void {
    if (!this.drainPromise) {
      this.drainPromise = this.runDrainLoop();
    }
  }

  private wakeDrain(): void {
    const resolve = this.notifyWaiter;
    if (resolve) {
      this.notifyWaiter = null;
      resolve();
    }
  }

  private waitForUpdate(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.notifyWaiter = resolve;
    });
  }

  private async runDrainLoop(): Promise<void> {
    while (!this.cancelled) {
      const work = this.segments.get(this.nextInsertIndex);
      if (!work) {
        if (this.finishing) {
          const nextAvailable = this.findNextAvailableIndex(this.nextInsertIndex);
          if (nextAvailable === null) {
            break;
          }
          this.nextInsertIndex = nextAvailable;
          continue;
        }
        await this.waitForUpdate();
        continue;
      }

      const index = this.nextInsertIndex;
      const result = await work;
      this.nextInsertIndex = index + 1;
      if (this.cancelled) {
        break;
      }

      if (!result.ok) {
        this.failedCount += 1;
        continue;
      }

      const segment = result.segment;
      if (!segment || segment.skipped || segment.cleanedText.trim().length === 0) {
        continue;
      }

      this.collected.set(index, segment);
      if (!this.detectedLanguage && segment.detectedLanguage) {
        this.detectedLanguage = segment.detectedLanguage;
      }
      if (!this.language && segment.language) {
        this.language = segment.language;
      }

      if (this.focusLost || !this.options.canStillInsert()) {
        this.focusLost = true;
        this.failedCount += 1;
        continue;
      }

      const cleaned = segment.cleanedText.trim();
      const needsLeadingSpace = computeNeedsLeadingSpace(this.lastInsertedText, cleaned);

      let injected = false;
      let method: InjectionMethod | null = null;
      try {
        const outcome = await this.options.injectSegment(cleaned, needsLeadingSpace, index, this.controller.signal);
        if (typeof outcome === "boolean") {
          injected = outcome;
        } else {
          injected = outcome.success;
          method = outcome.method ?? null;
        }
      } catch {
        injected = false;
      }

      if (this.cancelled) {
        break;
      }

      if (injected) {
        this.insertedCount += 1;
        this.insertedIndices.add(index);
        this.lastInsertedText = cleaned;
        if (method) {
          this.lastInjectionMethod = method;
        }
        this.options.onSegmentInserted?.(this.buildProgressSnapshot());
      } else {
        this.failedCount += 1;
        if (!this.options.canStillInsert()) {
          this.focusLost = true;
        }
      }
    }
  }

  private findNextAvailableIndex(fromIndex: number): number | null {
    let minIndex: number | null = null;
    for (const index of this.segments.keys()) {
      if (index >= fromIndex && (minIndex === null || index < minIndex)) {
        minIndex = index;
      }
    }
    return minIndex;
  }

  private buildProgressSnapshot(): LiveInsertionProgress {
    const ordered = [...this.collected.entries()].sort((a, b) => a[0] - b[0]);
    let rawText = "";
    let formattedText = "";
    let cleanedText = "";

    for (const [index, segment] of ordered) {
      if (!this.insertedIndices.has(index)) continue;
      rawText = appendSegmentText(rawText, segment.rawText);
      formattedText = appendSegmentText(formattedText, segment.formattedText);
      cleanedText = appendSegmentText(cleanedText, segment.cleanedText);
    }

    return {
      rawText,
      formattedText,
      cleanedText,
      insertedCount: this.insertedCount,
      detectedLanguage: this.detectedLanguage,
      language: this.language,
      lastInjectionMethod: this.lastInjectionMethod,
    };
  }

  private buildResult(): LiveInsertionQueueResult {
    const ordered = [...this.collected.entries()].sort((a, b) => a[0] - b[0]);
    let rawText = "";
    let formattedText = "";
    let cleanedText = "";
    let insertedText = "";
    let uninsertedText = "";
    let uninsertedRawText = "";
    let uninsertedFormattedText = "";

    for (const [index, segment] of ordered) {
      rawText = appendSegmentText(rawText, segment.rawText);
      formattedText = appendSegmentText(formattedText, segment.formattedText);
      cleanedText = appendSegmentText(cleanedText, segment.cleanedText);
      if (this.insertedIndices.has(index)) {
        insertedText = appendSegmentText(insertedText, segment.cleanedText);
      } else {
        uninsertedText = appendSegmentText(uninsertedText, segment.cleanedText);
        uninsertedRawText = appendSegmentText(uninsertedRawText, segment.rawText);
        uninsertedFormattedText = appendSegmentText(uninsertedFormattedText, segment.formattedText);
      }
    }

    return {
      rawText,
      formattedText,
      cleanedText,
      insertedText,
      uninsertedText,
      uninsertedRawText,
      uninsertedFormattedText,
      insertedCount: this.insertedCount,
      failedCount: this.failedCount,
      hasGap: this.hasGap,
      focusLost: this.focusLost,
      detectedLanguage: this.detectedLanguage,
      language: this.language,
      lastInjectionMethod: this.lastInjectionMethod,
    };
  }
}
