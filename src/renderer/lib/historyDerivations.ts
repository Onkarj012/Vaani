import type { DictationEntry } from "@shared/types";

export interface EntryFacts {
  wordCount: number;
  localDayIso: string;
  injected: boolean;
  timestamp: number;
}

export interface RecentHistoryItem {
  id: string;
  entry: DictationEntry;
  time: string;
  text: string;
  wordCount: number;
  app: string;
}

export function countWords(text: string): number {
  const words = text.trim().match(/\S+/g);
  return words?.length ?? 0;
}

export function computeEntryFacts(entries: DictationEntry[]): EntryFacts[] {
  return entries.map((entry) => {
    const date = new Date(entry.timestamp);
    return {
      wordCount: countWords(entry.cleanedText),
      localDayIso: startOfDay(date).toISOString(),
      injected: entry.injectionStatus === "injected",
      timestamp: date.getTime(),
    };
  });
}

// Selects the newest rows with the same Date.parse sort order as full history,
// then formats only that slice so older entries are not formatted.
export function deriveRecentHistoryItems(
  entries: DictationEntry[],
  limit = 4,
  now = new Date()
): RecentHistoryItem[] {
  if (limit <= 0 || entries.length === 0) return [];
  return entries
    .map((entry) => ({ entry, timestampMs: Date.parse(entry.timestamp) }))
    .sort((left, right) => right.timestampMs - left.timestampMs)
    .slice(0, limit)
    .map(({ entry }) => ({
      id: entry.id,
      entry,
      time: formatHistoryTime(entry.timestamp, now),
      text: entry.cleanedText,
      wordCount: countWords(entry.cleanedText),
      app: entry.appName?.trim() || "Unknown",
    }));
}

export function deriveStreak(facts: EntryFacts[], now = new Date()): number {
  const uniqueDays = Array.from(new Set(facts.map((fact) => fact.localDayIso))).sort().reverse();
  let streak = 0;
  let cursor = startOfDay(now);

  for (const dayIso of uniqueDays) {
    const day = new Date(dayIso);
    if (day.getTime() === cursor.getTime()) {
      streak += 1;
      cursor = new Date(cursor);
      cursor.setDate(cursor.getDate() - 1);
      continue;
    }

    if (day.getTime() < cursor.getTime()) {
      break;
    }
  }

  return streak;
}

// History rows and the Dashboard recent list show this string, with no separate date.
// Today stays a clock time. Older rows name the calendar day, and a different year
// names the year, so "This Week" and "Earlier" still say which day.
export function formatHistoryTime(timestamp: string, now = new Date()): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Invalid Date";
  const time = formatEnUs(date, CLOCK).replace(/[\u202f\u00a0]/g, " ");
  if (startOfDay(date).getTime() === startOfDay(now).getTime()) return time;
  const sameYear = date.getFullYear() === now.getFullYear();
  return `${formatEnUs(date, sameYear ? MONTH_DAY : MONTH_DAY_YEAR)}, ${time}`;
}

const CLOCK: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
const MONTH_DAY: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
const MONTH_DAY_YEAR: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" };

const formatters = new Map<Intl.DateTimeFormatOptions, Intl.DateTimeFormat>();

// Same text as date.toLocaleTimeString/toLocaleDateString("en-US", options), which builds a new
// formatter on every call. Pass a module constant as options so the cached formatter is reused.
// A formatter keeps the time zone it was made in, so it runs in UTC on the date's local parts.
// That way a time zone change needs no reset.
export function formatEnUs(date: Date, options: Intl.DateTimeFormatOptions): string {
  if (Number.isNaN(date.getTime())) return "Invalid Date";
  let formatter = formatters.get(options);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" });
    formatters.set(options, formatter);
  }
  return formatter.format(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()));
}

// Local calendar day, used to rebuild history labels after midnight.
export function localDayKey(now = new Date()): string {
  const day = startOfDay(now);
  const month = String(day.getMonth() + 1).padStart(2, "0");
  const date = String(day.getDate()).padStart(2, "0");
  return `${day.getFullYear()}-${month}-${date}`;
}

// Milliseconds until the next local midnight. At least 1 ms, so a timer scheduled
// exactly on the boundary cannot fire again in the same turn.
export function msUntilNextLocalDay(now = new Date()): number {
  const next = startOfDay(now);
  next.setDate(next.getDate() + 1);
  return Math.max(1, next.getTime() - now.getTime());
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}
