import type { DictationEntry, Snippet } from "@shared/types";
import { buildProof, summarizeProof, type ProofOptions, type ProofSummary } from "@renderer/lib/proofMarks";
import { formatEnUs } from "@renderer/lib/historyDerivations";

const CLOCK: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
const MONTH: Intl.DateTimeFormatOptions = { month: "short" };

// Formats a history timestamp for the row's right-hand time label.
export function historyTimeLabel(timestamp: string, now = new Date()): string {
  const date = new Date(timestamp);
  const time = formatEnUs(date, CLOCK);
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysAgo = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (daysAgo === 0) return time;
  if (daysAgo === 1) return `Yesterday, ${time}`;
  return `${date.getDate()} ${formatEnUs(date, MONTH)}, ${time}`;
}

// Change note ("2 fillers, 1 fix") for a history row, worked out when a row first asks for it.
// Keyed by id with the texts, so a history reload reuses notes and an edited entry gets a new one.
export function createRowSummaries(options: ProofOptions) {
  const cache = new Map<string, { raw: string; cleaned: string; text: string }>();
  return (entry: Pick<DictationEntry, "id" | "rawText" | "cleanedText">): string => {
    const hit = cache.get(entry.id);
    if (hit && hit.raw === entry.rawText && hit.cleaned === entry.cleanedText) return hit.text;
    const text = proofSummaryText(summarizeProof(buildProof(entry.rawText, entry.cleanedText, options)));
    cache.set(entry.id, { raw: entry.rawText, cleaned: entry.cleanedText, text });
    return text;
  };
}

// Row heights for a list where every closed row has one height and the open row has its own.
export interface RowHeights {
  row: number;
  open: number;
  openIndex: number;
}

// Offset of a row from the top of the list.
export function rowTop(index: number, heights: RowHeights): number {
  const { row, open, openIndex } = heights;
  return index * row + (openIndex >= 0 && index > openIndex ? open - row : 0);
}

function rowAt(y: number, count: number, heights: RowHeights): number {
  const { row, open, openIndex } = heights;
  const openTop = openIndex * row;
  const index = openIndex < 0 || y < openTop
    ? Math.floor(y / row)
    : y < openTop + open
      ? openIndex
      : openIndex + 1 + Math.floor((y - openTop - open) / row);
  return Math.min(count - 1, Math.max(0, index));
}

// Rows to render for a viewport, plus `overscan` rows past each edge.
export function rowRange(
  count: number,
  heights: RowHeights,
  viewTop: number,
  viewHeight: number,
  overscan: number,
): { start: number; end: number } {
  if (count === 0) return { start: 0, end: 0 };
  const first = rowAt(viewTop, count, heights);
  const last = rowAt(viewTop + viewHeight, count, heights);
  return { start: Math.max(0, first - overscan), end: Math.min(count, last + overscan + 1) };
}

// Builds the compact change summary shown under a history transcript.
export function proofSummaryText(summary: ProofSummary): string {
  const parts: string[] = [];
  if (summary.fillers) parts.push(`${summary.fillers} filler${summary.fillers === 1 ? "" : "s"}`);
  const fixes = summary.dictionaryFixes + summary.rewrites;
  if (fixes) parts.push(`${fixes} fix${fixes === 1 ? "" : "es"}`);
  if (summary.scratched) parts.push("scratch");
  return parts.join(", ");
}

// Filters a dictionary rule by its source, enabled state, and search text.
export function matchesDictionaryFilter(
  rule: { spoken: string; written: string; source?: string; enabled?: boolean },
  filter: "all" | "manual" | "auto" | "disabled",
  query: string,
): boolean {
  const normalized = query.trim().toLocaleLowerCase();
  // Manual and Auto list only enabled rules, matching their counts; Disabled lists the rest.
  const sourceMatches = filter === "all"
    || (filter === "disabled"
      ? rule.enabled === false
      : rule.enabled !== false && (filter === "auto" ? rule.source === "auto-suggested" : rule.source !== "auto-suggested"));
  return sourceMatches && (!normalized || `${rule.spoken} ${rule.written}`.toLocaleLowerCase().includes(normalized));
}

// Filters a snippet by its trigger or expanded text.
export function matchesSnippetQuery(snippet: Pick<Snippet, "trigger" | "content">, query: string): boolean {
  const normalized = query.trim().toLocaleLowerCase();
  return !normalized || `${snippet.trigger} ${snippet.content}`.toLocaleLowerCase().includes(normalized);
}

// Finds a same-trigger snippet whose app scope overlaps the proposed scope.
export function hasSnippetScopeConflict(
  snippets: readonly Snippet[],
  trigger: string,
  appProfileIds: readonly string[] | undefined,
  editingIndex?: number,
): boolean {
  const normalizedTrigger = trigger.trim().replace(/^\//, "").toLocaleLowerCase();
  const scope = appProfileIds && appProfileIds.length > 0 ? new Set(appProfileIds) : null;
  return snippets.some((snippet, index) => {
    if (index === editingIndex || snippet.trigger.toLocaleLowerCase() !== normalizedTrigger) return false;
    const existingScope = snippet.appProfileIds?.length ? new Set(snippet.appProfileIds) : null;
    return !scope || !existingScope || [...scope].some((id) => existingScope.has(id));
  });
}
