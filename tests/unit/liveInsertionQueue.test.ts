import { describe, expect, it, vi } from "vitest";
import type { AudioClip } from "@shared/types";
import { LiveInsertionQueue, computeNeedsLeadingSpace } from "@main/dictation/liveInsertionQueue";

function makeClip(tag: number): AudioClip {
  return {
    pcmData: [0.1 * ((tag % 5) + 1)],
    sampleRate: 16_000,
    durationSeconds: 1.5,
    rmsFrames: [0.08],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("LiveInsertionQueue", () => {
  it("inserts segments in strict ascending segmentIndex order even when later segments finish STT first", async () => {
    const seg0 = deferred<{ rawText: string; formattedText: string; cleanedText: string }>();
    const seg1 = deferred<{ rawText: string; formattedText: string; cleanedText: string }>();
    const seg2 = deferred<{ rawText: string; formattedText: string; cleanedText: string }>();
    const gates = [seg0, seg1, seg2];
    const insertOrder: Array<{ index: number; text: string; needsLeadingSpace: boolean }> = [];

    const queue = new LiveInsertionQueue({
      canStillInsert: () => true,
      processSegment: async (_clip, index) => gates[index]!.promise,
      injectSegment: async (text, needsLeadingSpace, index) => {
        insertOrder.push({ index, text, needsLeadingSpace });
        return { success: true, method: "ax" };
      },
    });

    queue.enqueue(0, makeClip(0));
    queue.enqueue(1, makeClip(1));
    queue.enqueue(2, makeClip(2));

    // Segment 2 finishes first, then 1, then 0 last.
    seg2.resolve({ rawText: "third", formattedText: "Third.", cleanedText: "Third." });
    seg1.resolve({ rawText: "second", formattedText: "Second.", cleanedText: "Second." });
    await Promise.resolve();
    await Promise.resolve();
    expect(insertOrder).toEqual([]);

    seg0.resolve({ rawText: "first", formattedText: "First.", cleanedText: "First." });
    const result = await queue.finish(null);

    expect(insertOrder).toEqual([
      { index: 0, text: "First.", needsLeadingSpace: false },
      { index: 1, text: "Second.", needsLeadingSpace: true },
      { index: 2, text: "Third.", needsLeadingSpace: true },
    ]);
    expect(result).toMatchObject({
      rawText: "first second third",
      formattedText: "First. Second. Third.",
      cleanedText: "First. Second. Third.",
      insertedCount: 3,
      failedCount: 0,
      focusLost: false,
      lastInjectionMethod: "ax",
    });
  });

  it("computes leading spaces cleanly for punctuation, newlines, and whitespace", () => {
    expect(computeNeedsLeadingSpace(null, "Hello")).toBe(false);
    expect(computeNeedsLeadingSpace("Hello.", "World.")).toBe(true);
    expect(computeNeedsLeadingSpace("Hello", ", world.")).toBe(false);
    expect(computeNeedsLeadingSpace("Hello", "!")).toBe(false);
    expect(computeNeedsLeadingSpace("Line 1\n", "Line 2")).toBe(false);
    expect(computeNeedsLeadingSpace("Hello ", "world")).toBe(false);
  });

  it("halts subsequent pastes when focus is lost while still collecting transcripts for history", async () => {
    let focused = true;
    const pasted: string[] = [];

    const queue = new LiveInsertionQueue({
      canStillInsert: () => focused,
      processSegment: async (_clip, index) => ({
        rawText: `raw ${index}`,
        formattedText: `Sentence ${index}.`,
        cleanedText: `Sentence ${index}.`,
      }),
      injectSegment: async (text, needsLeadingSpace, index) => {
        pasted.push(`${needsLeadingSpace ? " " : ""}${text}`);
        if (index === 0) {
          // User switched apps right after segment 0 landed.
          focused = false;
        }
        return true;
      },
    });

    queue.enqueue(0, makeClip(0));
    queue.enqueue(1, makeClip(1));
    const result = await queue.finish(makeClip(2));

    expect(pasted).toEqual(["Sentence 0."]);
    expect(result).toMatchObject({
      rawText: "raw 0 raw 1 raw 2",
      formattedText: "Sentence 0. Sentence 1. Sentence 2.",
      cleanedText: "Sentence 0. Sentence 1. Sentence 2.",
      insertedCount: 1,
      failedCount: 2,
      focusLost: true,
    });
  });

  it("aborts pending work cleanly when cancel() is called", async () => {
    const injectSpy = vi.fn(async () => true);
    let signalAborted = false;

    const queue = new LiveInsertionQueue({
      canStillInsert: () => true,
      processSegment: (_clip, _index, signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            signalAborted = true;
            resolve(null);
          }, { once: true });
        }),
      injectSegment: injectSpy,
    });

    queue.enqueue(0, makeClip(0));
    queue.cancel();
    const result = await queue.finish(null);

    expect(signalAborted).toBe(true);
    expect(injectSpy).not.toHaveBeenCalled();
    expect(result.insertedCount).toBe(0);
  });

  it("finishes cleanly with null tail after segments have already inserted", async () => {
    const queue = new LiveInsertionQueue({
      canStillInsert: () => true,
      processSegment: async () => ({
        rawText: "hello world",
        formattedText: "Hello world.",
        cleanedText: "Hello world.",
      }),
      injectSegment: async () => ({ success: true, method: "clipboard" }),
    });

    queue.enqueue(0, makeClip(0));
    const result = await queue.finish(null);

    expect(result.insertedCount).toBe(1);
    expect(result.failedCount).toBe(0);
    expect(result.cleanedText).toBe("Hello world.");
    expect(result.lastInjectionMethod).toBe("clipboard");
  });

  it("skips empty or skipped segments without counting failures or adding stray spaces", async () => {
    const pasted: Array<{ text: string; needsLeadingSpace: boolean }> = [];
    const queue = new LiveInsertionQueue({
      canStillInsert: () => true,
      processSegment: async (_clip, index) => {
        if (index === 1) {
          return { rawText: "", formattedText: "", cleanedText: "", skipped: true };
        }
        return {
          rawText: `word ${index}`,
          formattedText: `Word ${index}.`,
          cleanedText: `Word ${index}.`,
        };
      },
      injectSegment: async (text, needsLeadingSpace) => {
        pasted.push({ text, needsLeadingSpace });
        return true;
      },
    });

    queue.enqueue(0, makeClip(0));
    queue.enqueue(1, makeClip(1));
    queue.enqueue(2, makeClip(2));
    const result = await queue.finish(null);

    expect(pasted).toEqual([
      { text: "Word 0.", needsLeadingSpace: false },
      { text: "Word 2.", needsLeadingSpace: true },
    ]);
    expect(result.insertedCount).toBe(2);
    expect(result.failedCount).toBe(0);
    expect(result.hasGap).toBe(false);
    expect(result.uninsertedText).toBe("");
    expect(result.cleanedText).toBe("Word 0. Word 2.");
  });

  it("tracks missing segment indexes with hasGap and expectedCount while keeping inserted vs uninserted text separate", async () => {
    const progressUpdates: Array<{ cleanedText: string; insertedCount: number }> = [];
    let allowInsert = true;

    const queue = new LiveInsertionQueue({
      canStillInsert: () => allowInsert,
      onSegmentInserted: (progress) => {
        progressUpdates.push({ cleanedText: progress.cleanedText, insertedCount: progress.insertedCount });
      },
      processSegment: async (_clip, index) => ({
        rawText: `raw ${index}`,
        formattedText: `Sentence ${index}.`,
        cleanedText: `Sentence ${index}.`,
      }),
      injectSegment: async () => ({ success: true, method: "ax" }),
    });

    queue.enqueue(0, makeClip(0));
    await vi.waitFor(() => expect(queue.getInsertedCount()).toBe(1));
    expect(progressUpdates).toEqual([{ cleanedText: "Sentence 0.", insertedCount: 1 }]);

    // Segment 1 is missing (dropped over IPC). Focus is lost before tail arrives.
    expect(queue.hasContiguousSegments(2)).toBe(false);
    expect(queue.hasContiguousSegments(1)).toBe(true);
    allowInsert = false;

    const result = await queue.finish(makeClip(2), 2);

    expect(result.hasGap).toBe(true);
    expect(result.insertedCount).toBe(1);
    expect(result.failedCount).toBe(2); // 1 missing index (1) + 1 uninserted tail (2)
    expect(result.insertedText).toBe("Sentence 0.");
    expect(result.uninsertedText).toBe("Sentence 2.");
    expect(result.cleanedText).toBe("Sentence 0. Sentence 2.");
  });
});
