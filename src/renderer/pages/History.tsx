import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useSearchParams } from "react-router-dom";
import {
  Bug,
  Check,
  ChevronDown,
  Copy,
  Pencil,
  Trash2,
} from "lucide-react";
import type { DictationEntry, DictationTrace } from "@shared/types";
import { useVaaniUi } from "@renderer/context/vaani-ui";
import { useLocalDay } from "@renderer/hooks/useLocalDay";
import AppIcon from "@renderer/components/ui/AppIcon";
import { Button } from "@renderer/components/ui/button";
import { Tag } from "@renderer/components/ui/tag";
import FilterChips from "@renderer/components/ui/FilterChips";
import PageHeader from "@renderer/components/ui/PageHeader";
import { Segmented } from "@renderer/components/ui/Segmented";
import { Textarea } from "@renderer/components/ui/input";
import { formatHotkeyLabel } from "@renderer/components/HotkeyCapture";
import {
  buildProof,
  compileProofOptions,
  summarizeProof,
  type CompiledProofOptions,
  type ProofToken,
} from "@renderer/lib/proofMarks";
import { historyTimeLabel, proofSummaryText } from "@renderer/lib/listRows";
import {
  computeRowTop,
  computeSpacerGeometry,
  computeVisibleWindowRange,
  DEFAULT_HISTORY_ROW_HEIGHT,
  DEFAULT_HISTORY_VIEWPORT_HEIGHT,
  HISTORY_WINDOW_OVERSCAN,
  shouldShiftWindow,
  type HistoryWindowRange,
} from "@renderer/lib/historyWindow";
import SearchField from "@renderer/components/ui/SearchField";
import { cn } from "@renderer/lib/utils";

type HistoryFilter = "all" | "inserted" | "saved";
type DetailTab = "proof" | "cleaned" | "raw";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface CachedSummary {
  rawText: string;
  cleanedText: string;
  summary: string;
}

interface CachedSearch {
  cleanedText: string;
  formattedText: string;
  rawText: string;
  appName: string | null;
  cleanedLower: string;
  fullLower: string | null;
}

// Returns entries newest-first without re-sorting when already in descending order.
function sortEntriesDesc(entries: DictationEntry[]): DictationEntry[] {
  const len = entries.length;
  if (len <= 1) return entries;
  let sorted = true;
  let prev = Date.parse(entries[0]!.timestamp);
  const timestamps = new Float64Array(len);
  timestamps[0] = prev;
  for (let i = 1; i < len; i++) {
    const ts = Date.parse(entries[i]!.timestamp);
    timestamps[i] = ts;
    if (ts > prev) sorted = false;
    prev = ts;
  }
  if (sorted) return entries;
  const order = Array.from({ length: len }, (_, i) => i);
  order.sort((a, b) => timestamps[b]! - timestamps[a]!);
  return order.map((i) => entries[i]!);
}

// Finds the scroll container hosting the History section (AppLayout's <main> or nearest scrollable ancestor).
function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  if (!element) return null;
  const main = element.closest("main");
  if (main instanceof HTMLElement) return main;
  let node = element.parentElement;
  while (node) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return node;
    node = node.parentElement;
  }
  return null;
}

// Renders the expandable history list and its selected dictation details.
export default function History() {
  const {
    historyEntries,
    settings,
    updateHistoryEntry,
    deleteHistoryEntry,
    copyHistoryEntry,
  } = useVaaniUi();
  const localDay = useLocalDay();
  const [searchParams, setSearchParams] = useSearchParams();
  const query = searchParams.get("q") ?? "";
  const requestedEditId = searchParams.get("editEntryId");
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>("proof");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [traces, setTraces] = useState<
    Record<string, DictationTrace | null | "loading">
  >({});
  const processedEditId = useRef<string | null>(null);

  const sectionRef = useRef<HTMLElement | null>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const openArticleRef = useRef<HTMLElement | null>(null);
  const firstCollapsedRef = useRef<HTMLElement | null>(null);
  const sectionTopRef = useRef(220);
  const viewportHeightRef = useRef(DEFAULT_HISTORY_VIEWPORT_HEIGHT);
  const pendingScrollIndexRef = useRef<number | null>(null);
  const measuredRowHeightRef = useRef(false);
  const extraOpenHeightRef = useRef(0);

  const [rowHeight, setRowHeight] = useState(DEFAULT_HISTORY_ROW_HEIGHT);

  const entries = useMemo(() => sortEntriesDesc(historyEntries), [historyEntries]);

  const compiledOptions = useMemo(
    () =>
      compileProofOptions({
        fillers: [...settings.fillerWords, ...settings.extraFillerWords],
        corrections: settings.customCorrections,
      }),
    [
      settings.fillerWords,
      settings.extraFillerWords,
      settings.customCorrections,
    ],
  );

  // Proof summaries are computed lazily for visible rows and reused across history reloads.
  const summaryCacheRef = useRef<{
    options: CompiledProofOptions | null;
    map: Map<string, CachedSummary>;
  }>({ options: null, map: new Map() });
  if (summaryCacheRef.current.options !== compiledOptions) {
    summaryCacheRef.current.options = compiledOptions;
    summaryCacheRef.current.map.clear();
  }

  const getLineSummary = (entry: DictationEntry): string => {
    const cache = summaryCacheRef.current.map;
    const cached = cache.get(entry.id);
    if (
      cached &&
      cached.rawText === entry.rawText &&
      cached.cleanedText === entry.cleanedText
    ) {
      return cached.summary;
    }
    const summary = proofSummaryText(
      summarizeProof(buildProof(entry.rawText, entry.cleanedText, compiledOptions)),
    );
    cache.set(entry.id, {
      rawText: entry.rawText,
      cleanedText: entry.cleanedText,
      summary,
    });
    return summary;
  };

  // Search blobs are normalized lazily per entry and reused across keystrokes and reloads.
  const searchCacheRef = useRef(new Map<string, CachedSearch>());

  const visibleEntries = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (filter === "all" && !needle) return entries;
    const cache = searchCacheRef.current;
    return entries.filter((entry) => {
      if (
        filter === "inserted"
          ? entry.injectionStatus !== "injected"
          : filter === "saved" && entry.injectionStatus !== "saved"
      ) {
        return false;
      }
      if (!needle) return true;
      let cached = cache.get(entry.id);
      if (
        !cached ||
        cached.cleanedText !== entry.cleanedText ||
        cached.formattedText !== entry.formattedText ||
        cached.rawText !== entry.rawText ||
        cached.appName !== entry.appName
      ) {
        cached = {
          cleanedText: entry.cleanedText,
          formattedText: entry.formattedText,
          rawText: entry.rawText,
          appName: entry.appName,
          cleanedLower: entry.cleanedText.toLowerCase(),
          fullLower: null,
        };
        cache.set(entry.id, cached);
      }
      if (cached.cleanedLower.includes(needle)) return true;
      if (cached.fullLower === null) {
        cached.fullLower = `${cached.cleanedLower} ${entry.formattedText.toLowerCase()} ${entry.rawText.toLowerCase()} ${(entry.appName ?? "").toLowerCase()}`;
      }
      return cached.fullLower.includes(needle);
    });
  }, [entries, filter, query]);

  const counts = useMemo(() => {
    let inserted = 0;
    let saved = 0;
    for (const entry of entries) {
      if (entry.injectionStatus === "injected") inserted++;
      else if (entry.injectionStatus === "saved") saved++;
    }
    return { all: entries.length, inserted, saved };
  }, [entries]);

  const openIndex = useMemo(
    () => (openId ? visibleEntries.findIndex((entry) => entry.id === openId) : -1),
    [visibleEntries, openId],
  );
  const selected = openIndex >= 0 ? visibleEntries[openIndex]! : null;

  const [windowRange, setWindowRange] = useState<HistoryWindowRange>(() =>
    computeVisibleWindowRange({
      itemCount: visibleEntries.length,
      scrollTop: 0,
      sectionTop: sectionTopRef.current,
      viewportHeight: DEFAULT_HISTORY_VIEWPORT_HEIGHT,
      rowHeight: DEFAULT_HISTORY_ROW_HEIGHT,
      openIndex: -1,
      extraOpenHeight: 0,
    }),
  );
  const windowRangeRef = useRef(windowRange);
  windowRangeRef.current = windowRange;

  const visibleCountRef = useRef(visibleEntries.length);
  visibleCountRef.current = visibleEntries.length;
  const openIndexRef = useRef(openIndex);
  openIndexRef.current = openIndex;
  const rowHeightRef = useRef(rowHeight);
  rowHeightRef.current = rowHeight;

  const measureSectionTop = useCallback(() => {
    const section = sectionRef.current;
    const scroller = scrollerRef.current;
    if (!section || !scroller) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const sectionRect = section.getBoundingClientRect();
    const paddingTop = parseFloat(getComputedStyle(section).paddingTop) || 0;
    sectionTopRef.current = Math.max(
      0,
      sectionRect.top - scrollerRect.top + scroller.scrollTop + section.clientTop + paddingTop,
    );
    if (scroller.clientHeight > 0) {
      viewportHeightRef.current = scroller.clientHeight;
    }
  }, []);

  const syncWindowFromScroll = useCallback((force: boolean, flush = false) => {
    const scroller = scrollerRef.current;
    const input = {
      itemCount: visibleCountRef.current,
      scrollTop: scroller?.scrollTop ?? 0,
      sectionTop: sectionTopRef.current,
      viewportHeight: scroller?.clientHeight || viewportHeightRef.current,
      rowHeight: rowHeightRef.current,
      openIndex: openIndexRef.current,
      extraOpenHeight: extraOpenHeightRef.current,
    };
    if (!force && !shouldShiftWindow(windowRangeRef.current, input)) return;
    const next = computeVisibleWindowRange(input);
    const prev = windowRangeRef.current;
    if (next.start === prev.start && next.end === prev.end) return;
    windowRangeRef.current = next;
    if (flush) {
      flushSync(() => setWindowRange(next));
    } else {
      setWindowRange(next);
    }
  }, []);

  // Wire scroll and viewport resize listeners on the scroll container.
  useIsomorphicLayoutEffect(() => {
    const section = sectionRef.current;
    const scroller = findScrollContainer(section);
    scrollerRef.current = scroller;
    if (!scroller) return;
    measureSectionTop();
    syncWindowFromScroll(false);

    // Flush scroll updates synchronously so fast wheel/programmatic jumps paint zero blank frames.
    const onScroll = () => syncWindowFromScroll(false, true);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        measureSectionTop();
        syncWindowFromScroll(false);
      });
      ro.observe(scroller);
    }
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, [measureSectionTop, syncWindowFromScroll]);

  // Keep the window aligned when the list size changes or an editEntryId target scrolls into view.
  useIsomorphicLayoutEffect(() => {
    measureSectionTop();
    const pendingIndex = pendingScrollIndexRef.current;
    if (pendingIndex !== null && scrollerRef.current) {
      pendingScrollIndexRef.current = null;
      const targetTop = Math.max(
        0,
        sectionTopRef.current +
          computeRowTop(pendingIndex, rowHeightRef.current, -1, 0) -
          40,
      );
      scrollerRef.current.scrollTop = targetTop;
      syncWindowFromScroll(true);
      return;
    }
    syncWindowFromScroll(false);
  }, [visibleEntries.length, measureSectionTop, syncWindowFromScroll]);

  // Measure actual collapsed row height once when the first collapsed row mounts.
  useIsomorphicLayoutEffect(() => {
    if (measuredRowHeightRef.current) return;
    const el = firstCollapsedRef.current;
    if (!el) return;
    const measured = Math.round(el.offsetHeight);
    if (measured > 0) {
      measuredRowHeightRef.current = true;
      if (measured !== rowHeightRef.current) {
        rowHeightRef.current = measured;
        setRowHeight(measured);
      }
    }
  }, [visibleEntries.length > 0]);

  // Track the expanded row's extra height in a ref so spacers stay exact if the user scrolls past it.
  useIsomorphicLayoutEffect(() => {
    if (!openId) {
      extraOpenHeightRef.current = 0;
      return;
    }
    const el = openArticleRef.current;
    if (!el) return;
    const update = () => {
      extraOpenHeightRef.current = Math.max(
        0,
        Math.round(el.offsetHeight - rowHeightRef.current),
      );
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [openId, detailTab, editing, traces]);

  useEffect(() => {
    // Forget the last request once its param is gone, so the same entry can be opened again.
    if (!requestedEditId) {
      processedEditId.current = null;
      return;
    }
    if (processedEditId.current === requestedEditId) return;
    const targetIndex = entries.findIndex((item) => item.id === requestedEditId);
    if (targetIndex < 0) return;
    const entry = entries[targetIndex]!;
    processedEditId.current = requestedEditId;
    setFilter("all");
    setOpenId(entry.id);
    setDraft(entry.cleanedText);
    setEditing(true);
    extraOpenHeightRef.current = 0;
    pendingScrollIndexRef.current = targetIndex;
    const targetRange: HistoryWindowRange = {
      start: Math.max(0, targetIndex - HISTORY_WINDOW_OVERSCAN),
      end: Math.min(entries.length, targetIndex + 15 + HISTORY_WINDOW_OVERSCAN),
    };
    windowRangeRef.current = targetRange;
    setWindowRange(targetRange);
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("editEntryId");
        next.delete("q");
        return next;
      },
      { replace: true },
    );
  }, [requestedEditId, entries, setSearchParams]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (editing) {
        setEditing(false);
        setDraft(selected?.cleanedText ?? "");
        return;
      }
      if (openId) setOpenId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, openId, selected]);

  useEffect(() => {
    const traceId = selected?.traceId;
    if (!traceId || traces[traceId] !== undefined) return;
    setTraces((current) => ({ ...current, [traceId]: "loading" }));
    void window.vaani
      .getDictationTrace(traceId)
      .then((trace) =>
        setTraces((current) => ({ ...current, [traceId]: trace ?? null })),
      )
      .catch(() => setTraces((current) => ({ ...current, [traceId]: null })));
  }, [selected?.traceId, traces]);

  const setQuery = useCallback(
    (value: string) =>
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (value) next.set("q", value);
          else next.delete("q");
          return next;
        },
        { replace: true },
      ),
    [setSearchParams],
  );

  const close = useCallback(() => {
    setOpenId(null);
    setEditing(false);
    setDraft("");
    extraOpenHeightRef.current = 0;
  }, []);

  const handleToggleRow = useCallback((entry: DictationEntry) => {
    setOpenId((current) => {
      if (current === entry.id) {
        setEditing(false);
        setDraft("");
        extraOpenHeightRef.current = 0;
        return null;
      }
      setDraft(entry.cleanedText);
      setEditing(false);
      setDetailTab("proof");
      extraOpenHeightRef.current = 0;
      return entry.id;
    });
  }, []);

  const saveEdit = useCallback(() => {
    if (!selected) return;
    void updateHistoryEntry(selected.id, draft);
    setEditing(false);
  }, [selected, draft, updateHistoryEntry]);

  const deleteEntry = useCallback(() => {
    if (!selected) return;
    void deleteHistoryEntry(selected.id);
    close();
  }, [selected, deleteHistoryEntry, close]);

  const exportReport = useCallback(async (entry: DictationEntry) => {
    const report = await window.vaani.exportBugReport(entry.id);
    await window.vaani.copyText(JSON.stringify(report, null, 2));
  }, []);

  const proof = useMemo(
    () =>
      selected
        ? buildProof(selected.rawText, selected.cleanedText, compiledOptions)
        : [],
    [selected, compiledOptions],
  );
  const summary = useMemo(() => summarizeProof(proof), [proof]);
  const trace = selected?.traceId ? traces[selected.traceId] : undefined;
  const now = useMemo(() => new Date(), [localDay]);

  // Ensure the rendered slice immediately fills the viewport when expanding from a shorter filtered list.
  const effectiveRange = useMemo(() => {
    const count = visibleEntries.length;
    if (count === 0) return { start: 0, end: 0 };
    const minWindow = Math.ceil(viewportHeightRef.current / Math.max(1, rowHeight)) + HISTORY_WINDOW_OVERSCAN;
    if (
      windowRange.start >= count ||
      (windowRange.end - windowRange.start < minWindow && windowRange.end < count)
    ) {
      return computeVisibleWindowRange({
        itemCount: count,
        scrollTop: scrollerRef.current?.scrollTop ?? 0,
        sectionTop: sectionTopRef.current,
        viewportHeight: viewportHeightRef.current,
        rowHeight,
        openIndex,
        extraOpenHeight: extraOpenHeightRef.current,
      });
    }
    return windowRange;
  }, [visibleEntries.length, windowRange, rowHeight, openIndex]);

  const geometry = computeSpacerGeometry(
    effectiveRange,
    visibleEntries.length,
    rowHeight,
    openIndex,
    extraOpenHeightRef.current,
  );
  const renderedEntries = visibleEntries.slice(geometry.start, geometry.end);
  let assignedCollapsedMeasure = false;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        eyebrow="Kept on this Mac"
        title="History"
        subtitle="Everything you dictated, with what Vaani changed."
      />
      <div className="mb-4 flex shrink-0 flex-wrap items-center gap-3">
        <div data-history-search className="w-[340px] max-w-full">
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder="Search what you said…"
            hint="⌘K"
          />
        </div>
        <FilterChips
          value={filter}
          onChange={(value) => setFilter(value as HistoryFilter)}
          options={[
            { value: "all", label: "All", count: counts.all },
            { value: "inserted", label: "Inserted", count: counts.inserted },
            { value: "saved", label: "Saved", count: counts.saved },
          ]}
        />
      </div>
      <section
        ref={sectionRef}
        aria-label="Dictations"
        className="min-h-0 flex-1 overflow-y-auto rounded-card border border-line bg-card p-1.5"
      >
        {visibleEntries.length === 0 ? (
          <p className="px-5 py-12 text-center text-sm text-muted">
            {entries.length
              ? "No dictations match."
              : `No dictations yet. ${settings.dictationMode === "toggle" ? "Press" : "Hold"} ${formatHotkeyLabel(settings.primaryHotkey)} anywhere to start.`}
          </p>
        ) : (
          <>
            {geometry.topSpacer > 0 && (
              <div aria-hidden="true" style={{ height: geometry.topSpacer }} />
            )}
            {renderedEntries.map((entry) => {
              const isOpen = entry.id === openId;
              const time = historyTimeLabel(entry.timestamp, now);
              const lineSummary = getLineSummary(entry);
              let measureRef: React.Ref<HTMLElement> | undefined;
              if (isOpen) {
                measureRef = openArticleRef;
              } else if (!assignedCollapsedMeasure) {
                assignedCollapsedMeasure = true;
                measureRef = firstCollapsedRef;
              }
              return (
                <HistoryRow
                  key={entry.id}
                  articleRef={measureRef}
                  entry={entry}
                  isOpen={isOpen}
                  time={time}
                  lineSummary={lineSummary}
                  onToggle={handleToggleRow}
                >
                  {isOpen ? (
                    <HistoryRowDetail
                      entry={entry}
                      time={time}
                      detailTab={detailTab}
                      onDetailTabChange={setDetailTab}
                      editing={editing}
                      draft={draft}
                      onDraftChange={setDraft}
                      onStartEdit={() => {
                        setDraft(entry.cleanedText);
                        setEditing(true);
                      }}
                      onCancelEdit={() => {
                        setEditing(false);
                        setDraft(entry.cleanedText);
                      }}
                      onSaveEdit={saveEdit}
                      onCopy={() => void copyHistoryEntry(entry.cleanedText)}
                      onDelete={deleteEntry}
                      onExportReport={() => void exportReport(entry)}
                      proof={proof}
                      summary={summary}
                      trace={trace === "loading" ? undefined : trace}
                    />
                  ) : null}
                </HistoryRow>
              );
            })}
            {geometry.bottomSpacer > 0 && (
              <div aria-hidden="true" style={{ height: geometry.bottomSpacer }} />
            )}
          </>
        )}
      </section>
    </div>
  );
}

const HistoryRow = memo(function HistoryRow({
  articleRef,
  entry,
  isOpen,
  time,
  lineSummary,
  onToggle,
  children,
}: {
  articleRef?: React.Ref<HTMLElement>;
  entry: DictationEntry;
  isOpen: boolean;
  time: string;
  lineSummary: string;
  onToggle: (entry: DictationEntry) => void;
  children?: React.ReactNode;
}) {
  const app = entry.appName?.trim() || "Unknown app";
  const firstLineEnd = entry.cleanedText.indexOf("\n");
  const firstLine =
    firstLineEnd >= 0 ? entry.cleanedText.slice(0, firstLineEnd) : entry.cleanedText;

  return (
    <article
      ref={articleRef}
      className={cn("rounded-[18px]", isOpen && "bg-surface")}
    >
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={`history-${entry.id}`}
        onClick={() => onToggle(entry)}
        className={cn(
          "grid w-full grid-cols-[30px_minmax(0,1fr)_auto_136px_16px] items-center gap-3.5 rounded-[18px] px-3.5 py-[11px] text-left hover:bg-surface @max-[720px]/main:grid-cols-[30px_minmax(0,1fr)_auto_16px] @max-[720px]/main:[&_.history-time]:hidden",
          isOpen && "hover:bg-transparent",
        )}
      >
        <AppIcon name={app} bundleId={entry.appBundleId} size={30} />
        <span className="min-w-0">
          <span className="block truncate text-[14px] font-medium text-ink">
            {firstLine || "Empty dictation"}
          </span>
          <span className="mt-1 block truncate text-xs text-muted">
            {app}
            <span className="hidden @max-[720px]/main:inline">
              {" "}
              · {time}
            </span>
            {lineSummary && (
              <>
                {" "}
                · <span className="text-accent-ink">✎ {lineSummary}</span>
              </>
            )}
          </span>
        </span>
        {entry.injectionStatus === "saved" ? (
          <Tag tone="butter">Saved</Tag>
        ) : (
          <span />
        )}
        <span className="history-time whitespace-nowrap text-right text-xs text-muted">
          {time}
        </span>
        <ChevronDown
          size={15}
          className={cn(
            "text-faint transition-transform",
            isOpen && "rotate-180",
          )}
        />
      </button>
      {children}
    </article>
  );
});

function HistoryRowDetail({
  entry,
  time,
  detailTab,
  onDetailTabChange,
  editing,
  draft,
  onDraftChange,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onCopy,
  onDelete,
  onExportReport,
  proof,
  summary,
  trace,
}: {
  entry: DictationEntry;
  time: string;
  detailTab: DetailTab;
  onDetailTabChange: (tab: DetailTab) => void;
  editing: boolean;
  draft: string;
  onDraftChange: (value: string) => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onCopy: () => void;
  onDelete: () => void;
  onExportReport: () => void;
  proof: ProofToken[];
  summary: ReturnType<typeof summarizeProof>;
  trace: DictationTrace | null | undefined;
}) {
  const app = entry.appName?.trim() || "Unknown app";
  return (
    <div
      id={`history-${entry.id}`}
      role="region"
      aria-label={`${app} dictation, ${time}`}
      className="grid gap-2 px-4 pb-5 pl-[58px] @max-[720px]/main:pl-4"
    >
      <div className="min-w-0">
        <div className="flex items-center justify-between gap-3">
          <Segmented
            value={detailTab}
            onChange={(value) => onDetailTabChange(value as DetailTab)}
            options={[
              { value: "proof", label: "Proof" },
              {
                value: "cleaned",
                label: "Cleaned",
              },
              { value: "raw", label: "Raw" },
            ]}
          />
          <span className="label-meta text-[10px] text-faint">
            {detailTab === "proof"
              ? "What Vaani changed"
              : detailTab === "raw"
                ? "Before cleanup"
                : "What was typed"}
          </span>
        </div>
        {editing ? (
          <div className="mt-3 rounded-[18px] border border-line bg-card p-4">
            <Textarea
              aria-label="Edit dictation text"
              value={draft}
              onChange={(event) => onDraftChange(event.target.value)}
              rows={5}
              className="resize-y"
            />
            <div className="mt-3 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={onCancelEdit}>
                Cancel
              </Button>
              <Button size="sm" onClick={onSaveEdit}>
                <Check />
                Save
              </Button>
            </div>
          </div>
        ) : (
          <div className="my-3 rounded-[20px] border border-line bg-card p-5">
            <div
              className={cn(
                "min-h-[54px] whitespace-pre-line text-[16.5px] leading-[1.7] text-ink",
                detailTab === "raw" && "font-mono text-sm text-muted",
              )}
            >
              {detailTab === "raw" ? (
                entry.rawText
              ) : detailTab === "cleaned" ? (
                entry.cleanedText
              ) : (
                <ProofText tokens={proof} />
              )}
            </div>
            {detailTab === "proof" && <ProofLegend summary={summary} />}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button size="sm" onClick={onCopy}>
            <Copy />
            Copy
          </Button>
          <Button
            size="sm"
            variant="default"
            disabled={editing}
            onClick={onStartEdit}
          >
            <Pencil />
            Edit
          </Button>
          <span className="flex-1" />
          <Button
            size="sm"
            variant="danger"
            aria-label="Delete dictation"
            onClick={onDelete}
          >
            <Trash2 />
            Delete
          </Button>
        </div>
      </div>
      <details className="min-w-0">
        <summary className="w-fit cursor-pointer rounded-full py-1 text-xs font-semibold text-muted hover:text-ink">
          Diagnostics
        </summary>
        <Diagnostics entry={entry} trace={trace} />
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          onClick={onExportReport}
        >
          <Bug />
          Copy bug report
        </Button>
      </details>
    </div>
  );
}

// Renders proof tokens with the prototype's change marks.
function ProofText({ tokens }: { tokens: ProofToken[] }) {
  return (
    <>
      {tokens.map((token, index) => {
        if (token.kind === "break") return <br key={index} />;
        if (token.kind === "filler" || token.kind === "scratched")
          return (
            <Fragment key={index}>
              <s className="text-[#c2412d] decoration-[#c2412d] dark:text-[#f0907c] dark:decoration-[#f0907c]">
                {token.text}
              </s>{" "}
            </Fragment>
          );
        if (token.kind === "command")
          return (
            <span
              key={index}
              className="mx-1 rounded-md bg-blush px-1.5 py-0.5 font-mono text-[11px] text-[#7a2d66]"
            >
              ⌫ {token.text}
            </span>
          );
        if (token.kind === "fix")
          return (
            <Fragment key={index}>
              <span
                className={cn(
                  "inline-block rounded-md px-1 leading-[1.45] text-[#1d1d1d]",
                  token.dictionary ? "bg-sky" : "bg-butter",
                )}
              >
                <s className="mr-1 font-mono text-[11px] text-[#45515f]">
                  {token.from}
                </s>
                {token.to}
              </span>{" "}
            </Fragment>
          );
        if (token.kind === "added")
          return (
            <Fragment key={index}>
              <span className="rounded-md bg-butter px-1 text-[#1d1d1d]">
                {token.text}
              </span>{" "}
            </Fragment>
          );
        if (token.kind === "removed")
          return (
            <Fragment key={index}>
              <s className="text-muted">{token.text}</s>{" "}
            </Fragment>
          );
        return <span key={index}>{token.text} </span>;
      })}
    </>
  );
}

// Renders the proof legend from the changes found in the transcript.
function ProofLegend({
  summary,
}: {
  summary: ReturnType<typeof summarizeProof>;
}) {
  const count = (n: number, one: string, many: string) =>
    `${n} ${n === 1 ? one : many}`;
  const items = [
    {
      show: summary.fillers > 0,
      dot: "bg-[#c2412d] dark:bg-[#f0907c]",
      label: `${count(summary.fillers, "filler", "fillers")} removed`,
    },
    {
      show: summary.scratched > 0,
      dot: "bg-[#c2412d] dark:bg-[#f0907c]",
      label: "Scratched with ‘scratch that’",
    },
    {
      show: summary.dictionaryFixes > 0,
      dot: "bg-[#8fc3f0]",
      label: count(summary.dictionaryFixes, "dictionary fix", "dictionary fixes"),
    },
    {
      show: summary.rewrites > 0,
      dot: "bg-[#e5c453]",
      label: count(summary.rewrites, "text fix", "text fixes"),
    },
  ].filter((item) => item.show);
  return (
    <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 border-t border-dashed border-line pt-3 text-xs text-muted">
      {items.length ? (
        items.map((item) => (
          <span key={item.label} className="inline-flex items-center gap-1.5">
            <i aria-hidden="true" className={cn("size-2 rounded-full", item.dot)} />
            {item.label}
          </span>
        ))
      ) : (
        <span>Vaani only added punctuation and capitals</span>
      )}
    </div>
  );
}

// Shows diagnostics only when the trace contains the corresponding data.
function Diagnostics({
  entry,
  trace,
}: {
  entry: DictationEntry;
  trace: DictationTrace | null | undefined;
}) {
  const cells: { label: string; value?: string; detail?: string }[] = [
    {
      label: "Outcome",
      value:
        trace?.outcome ??
        (entry.injectionStatus === "saved" ? "Saved to History" : "Inserted"),
    },
    {
      label: "Target",
      value: trace?.targetAppName ?? entry.appName ?? undefined,
      detail: insertMethodLabel(
        trace?.injectionMethod ?? entry.injectionMethod ?? undefined,
      ),
    },
    {
      label: "Speech to text",
      value: trace?.sttProvider ?? undefined,
      detail:
        trace?.sttLatencyMs === undefined
          ? undefined
          : `${trace.sttLatencyMs} ms`,
    },
    {
      label: "Cleanup",
      value: trace?.stages?.formatterUsed ?? undefined,
      detail:
        trace?.formattingLatencyMs === undefined
          ? undefined
          : `${trace.formattingLatencyMs} ms`,
    },
    {
      label: "Quality / reason",
      value: trace?.qualityDecision?.action ?? undefined,
      detail:
        trace?.qualityDecision?.reason ?? trace?.rejectionReason ?? undefined,
    },
  ];
  const shown = cells.filter((cell) => cell.value || cell.detail);
  return shown.length ? (
    <div className="mt-2 grid grid-cols-2 gap-2 @max-[720px]/main:grid-cols-1">
      {shown.map((cell) => (
        <div key={cell.label} className="min-w-0 rounded-[14px] bg-card p-3">
          <span className="block text-xs text-muted">{cell.label}</span>
          {cell.value && (
            <b className="mt-1 block break-words text-[13px] font-semibold text-ink">
              {cell.value}
            </b>
          )}
          {cell.detail && (
            <small className="mt-0.5 block break-words text-xs text-muted">
              {cell.detail}
            </small>
          )}
        </div>
      ))}
    </div>
  ) : (
    <p className="mt-2 rounded-[14px] bg-card p-3 text-sm text-muted">
      No diagnostics were recorded.
    </p>
  );
}

// Names the insertion method the way Settings does.
function insertMethodLabel(method: string | undefined): string | undefined {
  if (method === "ax") return "Accessibility API";
  if (method === "clipboard") return "Clipboard paste";
  return method;
}
