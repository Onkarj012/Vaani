import { describe, expect, it, vi } from "vitest";
import type { DictationEntry } from "@shared/types";
import {
  countWords,
  deriveRecentHistoryItems,
  formatHistoryTime,
  localDayKey,
  msUntilNextLocalDay,
} from "@renderer/lib/historyDerivations";

const now = new Date(2026, 10, 11, 18, 30, 0);

function entry(
  timestamp: Date | string,
  overrides: Partial<DictationEntry> = {},
): DictationEntry {
  return {
    id: "entry-1",
    timestamp: typeof timestamp === "string" ? timestamp : timestamp.toISOString(),
    rawText: "hello",
    formattedText: "hello",
    cleanedText: "hello",
    durationSeconds: 4,
    appBundleId: null,
    appName: "Notes",
    injectionStatus: "injected",
    injectionMethod: "clipboard",
    language: "en",
    ...overrides,
  };
}

describe("formatHistoryTime", () => {
  it("keeps a dictation from today as a clock time", () => {
    expect(formatHistoryTime(new Date(2026, 10, 11, 15, 42).toISOString(), now)).toBe("3:42 PM");
  });

  it("names the calendar day for yesterday and for earlier days this year", () => {
    expect(formatHistoryTime(new Date(2026, 10, 10, 9, 5).toISOString(), now)).toBe("Nov 10, 9:05 AM");
    expect(formatHistoryTime(new Date(2026, 9, 2, 8, 0).toISOString(), now)).toBe("Oct 2, 8:00 AM");
  });

  it("includes the year when the dictation is from another year", () => {
    expect(formatHistoryTime(new Date(2025, 10, 11, 15, 42).toISOString(), now)).toBe("Nov 11, 2025, 3:42 PM");
  });

  it("returns a readable label when the timestamp cannot be parsed", () => {
    expect(formatHistoryTime("not-a-date", now)).toBe("Invalid Date");
  });
});

describe("deriveRecentHistoryItems", () => {
  it("shows the dated label on older recent rows", () => {
    const [item] = deriveRecentHistoryItems([entry(new Date(2026, 10, 10, 9, 5))], 4, now);
    expect(item?.time).toBe("Nov 10, 9:05 AM");
  });

  it("moves a same-day dictation off the clock-only label once the calendar day changes", () => {
    const dictatedAt = new Date(2026, 10, 11, 15, 42);
    const [onTheDay] = deriveRecentHistoryItems([entry(dictatedAt)], 4, now);
    const [nextMorning] = deriveRecentHistoryItems([entry(dictatedAt)], 4, new Date(2026, 10, 12, 8, 0));
    expect(onTheDay?.time).toBe("3:42 PM");
    expect(nextMorning?.time).toBe("Nov 11, 3:42 PM");
  });

  it("matches full-history sort order and labels for mixed, equal, and invalid timestamps", () => {
    const equalTime = new Date(2026, 10, 11, 14, 15);
    const fixtures: DictationEntry[][] = [
      // Unsorted mix with equal timestamps and an invalid timestamp in the middle.
      [
        entry(new Date(2025, 10, 11, 15, 42), { id: "last-year", cleanedText: "one two", appName: "  Slack  " }),
        entry(equalTime, { id: "tie-first", cleanedText: "first tie", appName: null }),
        entry("not-a-date", { id: "invalid-mid", cleanedText: "bad date row", appName: "" }),
        entry(new Date(2026, 10, 11, 17, 5), { id: "newest", cleanedText: "latest note here", appName: "VS Code" }),
        entry(equalTime, { id: "tie-second", cleanedText: "second tie", appName: "Mail" }),
        entry(new Date(2026, 10, 10, 9, 5), { id: "yesterday", cleanedText: "from yesterday", appName: "Notes" }),
      ],
      // Leading invalid timestamp (must match Array.prototype.sort with NaN comparator).
      [
        entry("not-a-date", { id: "invalid-head", cleanedText: "bad head" }),
        entry(new Date(2026, 10, 8, 10, 0), { id: "older" }),
        entry(new Date(2026, 10, 11, 16, 0), { id: "newer-1" }),
        entry(new Date(2026, 10, 11, 15, 0), { id: "newer-2" }),
        entry(new Date(2026, 10, 11, 17, 0), { id: "newer-3" }),
      ],
      // Trailing invalid timestamp.
      [
        entry(new Date(2026, 10, 11, 11, 0), { id: "a" }),
        entry(new Date(2026, 10, 11, 12, 0), { id: "b" }),
        entry(new Date(2026, 10, 11, 13, 0), { id: "c" }),
        entry(new Date(2026, 10, 11, 14, 0), { id: "d" }),
        entry("not-a-date", { id: "invalid-tail" }),
      ],
    ];

    for (const entries of fixtures) {
      const expected = [...entries]
        .sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp))
        .slice(0, 4)
        .map((item) => ({
          id: item.id,
          entry: item,
          time: formatHistoryTime(item.timestamp, now),
          text: item.cleanedText,
          wordCount: countWords(item.cleanedText),
          app: item.appName?.trim() || "Unknown",
        }));

      expect(deriveRecentHistoryItems(entries, 4, now)).toEqual(expected);
    }
  });

  it("formats only the four recent rows instead of the whole history", () => {
    const baseMs = new Date(2026, 10, 11, 18, 0).getTime();
    const entries = Array.from({ length: 50 }, (_, index) =>
      entry(new Date(baseMs - ((index * 17) % 50) * 60 * 60 * 1000), {
        id: `row-${index}`,
        cleanedText: `dictation ${index}`,
      }),
    );

    // Every label reads Intl.DateTimeFormat.format once: a clock for each row, plus a date for rows from other days.
    const formatter: { format: unknown } = Intl.DateTimeFormat.prototype;
    const formatSpy = vi.spyOn(formatter, "format", "get");
    try {
      const items = deriveRecentHistoryItems(entries, 4, now);
      expect(items).toHaveLength(4);
      expect(formatSpy.mock.calls.length).toBeGreaterThanOrEqual(4);
      expect(formatSpy.mock.calls.length).toBeLessThanOrEqual(8);
    } finally {
      formatSpy.mockRestore();
    }
  });
});

describe("local day refresh", () => {
  it("names the local calendar day, including the year boundary", () => {
    expect(localDayKey(now)).toBe("2026-11-11");
    expect(localDayKey(new Date(2026, 11, 31, 23, 59, 59))).toBe("2026-12-31");
    expect(localDayKey(new Date(2027, 0, 1, 0, 0, 1))).toBe("2027-01-01");
  });

  it("waits until the next local midnight, and at least one millisecond", () => {
    const evening = new Date(2026, 11, 31, 23, 0, 0);
    expect(msUntilNextLocalDay(evening)).toBe(60 * 60 * 1000);
    expect(msUntilNextLocalDay(new Date(2027, 0, 1, 0, 0, 0))).toBe(24 * 60 * 60 * 1000);
  });
});
