import { useEffect, useState } from "react";

export const ROW_BATCH_SIZE = 100;

export interface RowBatchState {
  query: string;
  count: number;
}

// A different query starts again from the first batch. Returning to an old query does not bring back its old count.
export function resetRowBatch(state: RowBatchState, query: string): RowBatchState {
  return state.query === query ? state : { query, count: ROW_BATCH_SIZE };
}

// Steps double the count up to 400 rows, then add 400. A bigger step mounts more rows in one frame.
export function growRowBatch(state: RowBatchState, query: string): RowBatchState {
  const current = resetRowBatch(state, query);
  return { query, count: current.count + Math.min(current.count, 400) };
}

export function hasMoreRows(total: number, count: number): boolean {
  return total > count;
}

// Rows at or past this index mount when scrolling reaches them, so they skip the entrance animation.
export function isBeyondFirstBatch(index: number): boolean {
  return index >= ROW_BATCH_SIZE;
}

// The first batch, plus every row up to the last pinned row (one being edited or expanded), so the list has no gap.
export function visibleRows<T>(rows: T[], count: number, isPinned: (row: T) => boolean): T[] {
  const lastPinned = rows.map(isPinned).lastIndexOf(true);
  return rows.slice(0, Math.max(count, lastPinned + 1));
}

// Grows the batch when the sentinel after the last row nears the viewport.
export function useBatchedRows(total: number, query: string) {
  const [stored, setStored] = useState<RowBatchState>({ query, count: ROW_BATCH_SIZE });
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const current = resetRowBatch(stored, query);
  if (current !== stored) setStored(current);
  const count = current.count;
  const hasMore = hasMoreRows(total, count);

  useEffect(() => {
    if (!sentinel || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setStored((state) => growRowBatch(state, query));
      },
      { rootMargin: "0px 0px 800px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinel, hasMore, query, count]);

  return { count, hasMore, setSentinel };
}
