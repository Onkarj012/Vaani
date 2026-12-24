import { useEffect, useState } from "react";

export const ROW_BATCH_SIZE = 100;

export interface RowBatchState {
  query: string;
  count: number;
}

// A new query starts again from the first batch, even when the old query had grown.
export function rowBatchCount(state: RowBatchState, query: string): number {
  return state.query === query ? state.count : ROW_BATCH_SIZE;
}

export function growRowBatch(state: RowBatchState, query: string): RowBatchState {
  return { query, count: rowBatchCount(state, query) + ROW_BATCH_SIZE };
}

export function hasMoreRows(total: number, count: number): boolean {
  return total > count;
}

// Rows at or past this index mount when scrolling reaches them, so they skip the entrance animation.
export function isBeyondFirstBatch(index: number): boolean {
  return index >= ROW_BATCH_SIZE;
}

// Keeps the first batch and any pinned row (one being edited or expanded), in list order.
export function visibleRows<T>(rows: T[], count: number, isPinned: (row: T) => boolean): T[] {
  return rows.filter((row, index) => index < count || isPinned(row));
}

// Grows the batch when the sentinel after the last row nears the viewport.
export function useBatchedRows(total: number, query: string) {
  const [stored, setStored] = useState<RowBatchState>({ query, count: ROW_BATCH_SIZE });
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const count = rowBatchCount(stored, query);
  const hasMore = hasMoreRows(total, count);

  useEffect(() => {
    if (!sentinel || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setStored((current) => growRowBatch(current, query));
      },
      { rootMargin: "0px 0px 800px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinel, hasMore, query, count]);

  return { count, hasMore, setSentinel };
}
