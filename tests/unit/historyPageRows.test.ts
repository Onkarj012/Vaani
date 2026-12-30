import { afterEach, describe, expect, it, vi } from "vitest";
import type { DictationEntry } from "@shared/types";

const proofCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("@renderer/lib/proofMarks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@renderer/lib/proofMarks")>();
  return {
    ...actual,
    buildProof: (...args: Parameters<typeof actual.buildProof>) => {
      proofCalls.count++;
      return actual.buildProof(...args);
    },
  };
});

import { buildProof, summarizeProof } from "@renderer/lib/proofMarks";
import { createRowSummaries, historyTimeLabel, proofSummaryText, rowRange, rowTop } from "@renderer/lib/listRows";
import { formatHistoryTime } from "@renderer/lib/historyDerivations";
import { formatTerminalTimestamp } from "@renderer/context/vaani-ui";

const options = {
  fillers: ["uh", "um", "like", "you know", "actually"],
  corrections: [
    { spoken: "razor pay", written: "Razorpay", enabled: true },
    { spoken: "web hook", written: "webhook", enabled: true },
    { spoken: "grok", written: "Groq", enabled: false },
  ],
};

const PAIRS: [string, string][] = [
  ["uh so deployed the web hook retry fix um can someone run the razor pay flow", "Deployed the webhook retry fix. Can someone run the Razorpay flow?"],
  ["move cricket to six am scratch that move cricket to seven am", "Move cricket to 7 am."],
  ["hello there", "Hello there."],
  ["you know we should like profile it", "We should profile it."],
  ["grok returned five zero three", "Groq returned 503."],
  ["first line new line second line", "First line\nSecond line"],
  ["", ""],
  ["one two three", "Four five six seven."],
];

function entry(i: number, raw = "uh hello", cleaned = "Hello."): Pick<DictationEntry, "id" | "rawText" | "cleanedText"> {
  return { id: `entry-${i}`, rawText: raw, cleanedText: cleaned };
}

afterEach(() => {
  proofCalls.count = 0;
});

describe("history row change notes", () => {
  it("match the full buildProof path for every pair", () => {
    const summaryFor = createRowSummaries(options);
    PAIRS.forEach(([raw, cleaned], i) => {
      const expected = proofSummaryText(summarizeProof(buildProof(raw, cleaned, options)));
      expect(summaryFor(entry(i, raw, cleaned))).toBe(expected);
    });
  });

  it("are worked out once per entry text and again after an edit", () => {
    const summaryFor = createRowSummaries(options);
    summaryFor(entry(1));
    summaryFor({ ...entry(1) });
    expect(proofCalls.count).toBe(1);
    expect(summaryFor(entry(1, "uh hello", "Hi."))).toBe(
      proofSummaryText(summarizeProof(buildProof("uh hello", "Hi.", options))),
    );
  });

  it("cost buildProof calls for the rows on screen, not for the whole history", () => {
    const heights = { row: 62, open: 62, openIndex: -1 };
    const callsFor = (count: number) => {
      proofCalls.count = 0;
      const summaryFor = createRowSummaries(options);
      const { start, end } = rowRange(count, heights, 0, 820, 8);
      for (let i = start; i < end; i++) summaryFor(entry(i));
      return proofCalls.count;
    };
    expect(callsFor(2000)).toBe(callsFor(100));
    expect(callsFor(2000)).toBeLessThan(40);
  });
});

describe("history row layout", () => {
  const heights = { row: 60, open: 300, openIndex: 10 };

  it("places rows below the open row after its full height", () => {
    expect(rowTop(10, heights)).toBe(600);
    expect(rowTop(11, heights)).toBe(900);
    expect(rowTop(11, { ...heights, openIndex: -1 })).toBe(660);
  });

  it("covers the viewport anywhere in the list, including the end", () => {
    expect(rowRange(2000, heights, 0, 600, 2)).toEqual({ start: 0, end: 13 });
    expect(rowRange(2000, heights, 700, 120, 0)).toEqual({ start: 10, end: 11 });
    const end = rowRange(2000, heights, rowTop(1999, heights) + 60 - 600, 600, 2);
    expect(end.end).toBe(2000);
    expect(end.start).toBe(2000 - 10 - 2);
    expect(rowRange(0, heights, 0, 600, 2)).toEqual({ start: 0, end: 0 });
  });
});

describe("time labels", () => {
  const now = new Date(2026, 11, 30, 18, 30, 0);
  const stamps = [
    new Date(2026, 11, 30, 0, 5),
    new Date(2026, 11, 30, 12, 0),
    new Date(2026, 11, 30, 17, 59, 7),
    new Date(2026, 11, 29, 9, 5),
    new Date(2026, 11, 29, 23, 59),
    new Date(2026, 6, 4, 13, 45),
    new Date(2026, 0, 1, 0, 0),
    new Date(2025, 2, 9, 7, 3),
    new Date(2019, 10, 11, 22, 41),
  ].map((d) => d.toISOString()).concat("not a date");

  // Today's toLocale-based labels, copied from before the change.
  const oldHistoryTimeLabel = (timestamp: string, at: Date) => {
    const date = new Date(timestamp);
    const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const today = new Date(at.getFullYear(), at.getMonth(), at.getDate());
    const daysAgo = Math.round((today.getTime() - day.getTime()) / 86_400_000);
    if (daysAgo === 0) return time;
    if (daysAgo === 1) return `Yesterday, ${time}`;
    return `${date.getDate()} ${date.toLocaleDateString("en-US", { month: "short" })}, ${time}`;
  };
  const oldFormatHistoryTime = (timestamp: string, at: Date) => {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return "Invalid Date";
    const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/[\u202f\u00a0]/g, " ");
    const sod = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (sod(date) === sod(at)) return time;
    const sameYear = date.getFullYear() === at.getFullYear();
    return `${date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) })}, ${time}`;
  };
  const oldTerminal = (timestamp: string, at: Date) => {
    const date = new Date(timestamp);
    const same = (a: Date, b: Date) =>
      a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    if (same(date, at)) return date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    const yesterday = new Date(at);
    yesterday.setDate(at.getDate() - 1);
    if (same(date, yesterday)) return `YESTERDAY_${date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric" }).toUpperCase();
  };

  it("are identical to the old labels and skip toLocale calls", () => {
    vi.useFakeTimers({ now, toFake: ["Date"] });
    const expected = stamps.map((t) => [oldHistoryTimeLabel(t, now), oldFormatHistoryTime(t, now), oldTerminal(t, now)]);
    const time = vi.spyOn(Date.prototype, "toLocaleTimeString");
    const date = vi.spyOn(Date.prototype, "toLocaleDateString");
    const actual = stamps.map((t) => [historyTimeLabel(t, now), formatHistoryTime(t, now), formatTerminalTimestamp(t)]);
    vi.useRealTimers();
    expect(actual).toEqual(expected);
    expect(time).not.toHaveBeenCalled();
    expect(date).not.toHaveBeenCalled();
  });
});
