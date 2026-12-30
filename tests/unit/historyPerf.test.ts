import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@shared/defaults";
import type { DictationEntry, Settings } from "@shared/types";
import { VaaniUiProvider } from "@renderer/context/vaani-ui";
import { formatHistoryTime } from "@renderer/lib/historyDerivations";
import { historyTimeLabel, proofSummaryText } from "@renderer/lib/listRows";
import {
  computeRowTop,
  computeSpacerGeometry,
  computeVisibleWindowRange,
  shouldShiftWindow,
} from "@renderer/lib/historyWindow";
import * as localDayHook from "@renderer/hooks/useLocalDay";
import * as proofMarks from "@renderer/lib/proofMarks";

vi.mock("@renderer/lib/proofMarks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@renderer/lib/proofMarks")>();
  return {
    ...actual,
    buildProof: vi.fn(actual.buildProof),
  };
});

import History from "@renderer/pages/History";

function makeEntry(index: number, timestamp: Date, overrides: Partial<DictationEntry> = {}): DictationEntry {
  return {
    id: `entry-${index}`,
    timestamp: timestamp.toISOString(),
    rawText: "uh so deployed the web hook fix um run razor pay flow",
    formattedText: "Deployed the webhook fix. Run Razorpay flow.",
    cleanedText: "Deployed the webhook fix. Run Razorpay flow.",
    durationSeconds: 5,
    appBundleId: "com.tinyspeck.slackmacgap",
    appName: "Slack",
    injectionStatus: index % 5 === 0 ? "saved" : "injected",
    injectionMethod: "ax",
    language: "en",
    detectedLanguage: "en",
    ...overrides,
  };
}

function makeSettings(): Settings {
  return {
    ...DEFAULT_SETTINGS,
    fillerWords: ["uh", "um", "like", "you know", "actually"],
    extraFillerWords: ["sort of"],
    customCorrections: [
      { spoken: "razor pay", written: "Razorpay", enabled: true },
      { spoken: "web hook", written: "webhook", enabled: true },
      { spoken: "grok", written: "Groq", enabled: false },
    ],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("History proof summaries with compiled options", () => {
  const options = {
    fillers: ["uh", "um", "like", "you know", "actually", "sort of"],
    corrections: [
      { spoken: "razor pay", written: "Razorpay", enabled: true },
      { spoken: "web hook", written: "webhook", enabled: true },
      { spoken: "cap gemini", written: "Capgemini", enabled: true },
      { spoken: "grok", written: "Groq", enabled: false },
    ],
  };

  const pairs: Array<[string, string, string]> = [
    ["uh so you know the fix is ready", "So the fix is ready.", "2 fillers"],
    ["pay with razor pay today", "Pay with Razorpay today.", "1 fix"],
    ["um deployed web hook and razor pay", "Deployed webhook and Razorpay.", "1 filler, 2 fixes"],
    ["ship it today scratch that ship it tomorrow", "Ship it tomorrow.", "scratch"],
    ["the fix is ready", "The fix is ready.", ""],
    ["um first point second point", "First point.\n  - second point", "1 filler, 1 fix"],
    ["actually grok returned five zero three", "Groq returned 503.", "1 filler, 2 fixes"],
    ["sort of send the cap gemini notes", "Send the Capgemini notes.", "1 filler, 1 fix"],
    ["hello world", "Hello big world!", "1 fix"],
    ["extra dropped word here", "Extra here.", "1 fix"],
    ["", "", ""],
    [
      Array.from({ length: 1200 }, (_, i) => `w${i}`).join(" "),
      Array.from({ length: 1200 }, (_, i) => `x${i}`).join(" "),
      "",
    ],
  ];

  it("produces identical proof tokens and note text via compileProofOptions", () => {
    const compiled = proofMarks.compileProofOptions(options);

    for (const [raw, cleaned, expectedNote] of pairs) {
      const baselineTokens = proofMarks.buildProof(raw, cleaned, options);
      const compiledTokens = proofMarks.buildProof(raw, cleaned, compiled);
      expect(compiledTokens).toEqual(baselineTokens);
      const note = proofSummaryText(proofMarks.summarizeProof(compiledTokens));
      expect(note).toBe(expectedNote);
    }
  });
});

describe("History time labels without per-row Intl calls", () => {
  const now = new Date(2026, 10, 7, 20, 0, 0);
  const cases = [
    { label: "today evening", date: new Date(2026, 10, 7, 19, 31) },
    { label: "today midnight", date: new Date(2026, 10, 7, 0, 5) },
    { label: "today noon", date: new Date(2026, 10, 7, 12, 0) },
    { label: "yesterday", date: new Date(2026, 10, 6, 9, 5) },
    { label: "earlier this year", date: new Date(2026, 0, 15, 8, 0) },
    { label: "older year", date: new Date(2024, 11, 31, 23, 45) },
  ];

  it("matches toLocaleTimeString/toLocaleDateString for today, yesterday, this year, and older years without invoking Intl per call", () => {
    // Capture reference labels using the exact original locale calls before spying.
    const expectedHistory = cases.map(({ date }) => {
      const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/[\u202f\u00a0]/g, " ");
      const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const daysAgo = Math.round((today.getTime() - day.getTime()) / 86_400_000);
      if (daysAgo === 0) return time;
      if (daysAgo === 1) return `Yesterday, ${time}`;
      return `${date.getDate()} ${date.toLocaleDateString("en-US", { month: "short" })}, ${time}`;
    });
    const expectedFormatted = cases.map(({ date }) => {
      const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/[\u202f\u00a0]/g, " ");
      if (
        date.getFullYear() === now.getFullYear() &&
        date.getMonth() === now.getMonth() &&
        date.getDate() === now.getDate()
      ) {
        return time;
      }
      const sameYear = date.getFullYear() === now.getFullYear();
      const dateLabel = date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        ...(sameYear ? {} : { year: "numeric" }),
      });
      return `${dateLabel}, ${time}`;
    });

    const timeSpy = vi.spyOn(Date.prototype, "toLocaleTimeString");
    const dateSpy = vi.spyOn(Date.prototype, "toLocaleDateString");

    cases.forEach(({ date }, index) => {
      const iso = date.toISOString();
      expect(historyTimeLabel(iso, now)).toBe(expectedHistory[index]);
      expect(formatHistoryTime(iso, now)).toBe(expectedFormatted[index]);
    });

    // Also verify year-boundary yesterday (Jan 1 looking back at Dec 31).
    const newYearDay = new Date(2026, 0, 1, 8, 0);
    const prevYearEve = new Date(2025, 11, 31, 23, 15);
    expect(historyTimeLabel(prevYearEve.toISOString(), newYearDay)).toBe("Yesterday, 11:15 PM");
    expect(formatHistoryTime(prevYearEve.toISOString(), newYearDay)).toBe("Dec 31, 2025, 11:15 PM");

    expect(timeSpy).not.toHaveBeenCalled();
    expect(dateSpy).not.toHaveBeenCalled();
  });
});

describe("History open proof work scales with visible rows, not history size", () => {
  function renderHistoryWithCount(count: number): { html: string; proofCalls: number } {
    const buildProofMock = vi.mocked(proofMarks.buildProof);
    buildProofMock.mockClear();

    const baseTime = new Date(2026, 10, 7, 20, 0).getTime();
    const entries = Array.from({ length: count }, (_, i) =>
      makeEntry(i, new Date(baseTime - i * 60_000)),
    );
    const noopAsync = async () => {};
    const noopBool = async () => false;
    const noopUsage = async () => ({ bytes: 0, sessions: 0 });

    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ["/app/history"] },
        React.createElement(
          VaaniUiProvider,
          {
            children: React.createElement(History),
            dictation: { status: "idle" },
            settings: makeSettings(),
            settingsLoading: false,
            updateSettings: noopAsync,
            settingsSaveError: null,
            dismissSettingsSaveError: () => {},
            history: {
              entries,
              loading: false,
              reload: noopAsync,
              updateEntry: noopAsync,
              deleteEntry: noopAsync,
              reinjectEntry: noopAsync,
              retryEntry: noopAsync,
              clearAll: noopAsync,
              recoveryEntries: [],
              recoveryReadiness: { state: "ready", entryCount: 0 },
              retryRecoveryTranscription: noopAsync,
              retryRecoveryFormatting: noopAsync,
              useRawRecoveryTranscript: noopAsync,
              retryRecoveryInsertion: noopAsync,
              copyRecoveryEntry: noopBool,
              playRecoveryAudio: noopBool,
              deleteRecoveryAudio: noopBool,
              discardRecoveryEntry: noopBool,
              getRecoveryStorageUsage: noopUsage,
              cleanupRecoveryAudio: noopUsage,
              clearRecoveryAudio: noopUsage,
            },
          },
        ),
      ),
    );
    return { html, proofCalls: buildProofMock.mock.calls.length };
  }

  it("calls buildProof for visible rows only, independent of total history size", () => {
    const small = renderHistoryWithCount(100);
    const large = renderHistoryWithCount(2000);

    expect(small.proofCalls).toBeGreaterThan(0);
    expect(small.proofCalls).toBeLessThanOrEqual(40);
    expect(large.proofCalls).toBe(small.proofCalls);
    expect(large.html).toContain("✎ 2 fillers, 3 fixes");
  });
});

describe("History window geometry", () => {
  it("computes consistent total height with and without an expanded row", () => {
    const rowHeight = 63;
    const itemCount = 2000;
    const extraOpenHeight = 240;

    for (const scrollTop of [0, 3000, 60000, 125500]) {
      for (const openIndex of [-1, 5, 1000, 1995]) {
        const range = computeVisibleWindowRange({
          itemCount,
          scrollTop,
          sectionTop: 220,
          viewportHeight: 764,
          rowHeight,
          openIndex,
          extraOpenHeight: openIndex >= 0 ? extraOpenHeight : 0,
        });
        const geom = computeSpacerGeometry(
          range,
          itemCount,
          rowHeight,
          openIndex,
          openIndex >= 0 ? extraOpenHeight : 0,
        );
        const renderedCollapsed = (geom.end - geom.start) * rowHeight;
        const openInside = openIndex >= geom.start && openIndex < geom.end ? extraOpenHeight : 0;
        const expectedTotal = itemCount * rowHeight + (openIndex >= 0 ? extraOpenHeight : 0);
        expect(geom.topSpacer + renderedCollapsed + openInside + geom.bottomSpacer).toBe(expectedTotal);
      }
    }
  });

  it("shifts window immediately on jump to end and ignores small scrolls within overscan", () => {
    const base = {
      itemCount: 2000,
      sectionTop: 220,
      viewportHeight: 764,
      rowHeight: 63,
      openIndex: -1,
      extraOpenHeight: 0,
    };
    const initial = computeVisibleWindowRange({ ...base, scrollTop: 0 });
    expect(shouldShiftWindow(initial, { ...base, scrollTop: 120 })).toBe(false);
    expect(shouldShiftWindow(initial, { ...base, scrollTop: 125500 })).toBe(true);
    const atEnd = computeVisibleWindowRange({ ...base, scrollTop: 125500 });
    expect(atEnd.end).toBe(2000);
    expect(atEnd.start).toBeGreaterThan(1950);
    expect(computeRowTop(1800, 63, -1, 0)).toBe(1800 * 63);
  });
});

describe("History midnight day rollover", () => {
  it("subscribes to useLocalDay directly and updates row time labels from clock-only to Yesterday after midnight", () => {
    vi.useFakeTimers();
    try {
      const useLocalDaySpy = vi.spyOn(localDayHook, "useLocalDay");
      const entryDate = new Date(2026, 10, 7, 23, 41, 0);
      const entries = [makeEntry(0, entryDate)];
      const noopAsync = async () => {};
      const noopBool = async () => false;
      const noopUsage = async () => ({ bytes: 0, sessions: 0 });
      const renderOnce = () =>
        renderToStaticMarkup(
          React.createElement(
            MemoryRouter,
            { initialEntries: ["/app/history"] },
            React.createElement(VaaniUiProvider, {
              children: React.createElement(History),
              dictation: { status: "idle" },
              settings: makeSettings(),
              settingsLoading: false,
              updateSettings: noopAsync,
              settingsSaveError: null,
              dismissSettingsSaveError: () => {},
              history: {
                entries,
                loading: false,
                reload: noopAsync,
                updateEntry: noopAsync,
                deleteEntry: noopAsync,
                reinjectEntry: noopAsync,
                retryEntry: noopAsync,
                clearAll: noopAsync,
                recoveryEntries: [],
                recoveryReadiness: { state: "ready", entryCount: 0 },
                retryRecoveryTranscription: noopAsync,
                retryRecoveryFormatting: noopAsync,
                useRawRecoveryTranscript: noopAsync,
                retryRecoveryInsertion: noopAsync,
                copyRecoveryEntry: noopBool,
                playRecoveryAudio: noopBool,
                deleteRecoveryAudio: noopBool,
                discardRecoveryEntry: noopBool,
                getRecoveryStorageUsage: noopUsage,
                cleanupRecoveryAudio: noopUsage,
                clearRecoveryAudio: noopUsage,
              },
            }),
          ),
        );

      vi.setSystemTime(new Date(2026, 10, 7, 23, 59, 0));
      const beforeMidnight = renderOnce();
      expect(beforeMidnight).toContain(">11:41 PM<");
      expect(beforeMidnight).not.toContain("Yesterday, 11:41 PM");
      // Called by both VaaniUiProvider and History itself (so History does not depend on shared context).
      expect(useLocalDaySpy.mock.calls.length).toBeGreaterThanOrEqual(2);

      vi.setSystemTime(new Date(2026, 10, 8, 0, 2, 0));
      const afterMidnight = renderOnce();
      expect(afterMidnight).toContain(">Yesterday, 11:41 PM<");
    } finally {
      vi.useRealTimers();
    }
  });
});
