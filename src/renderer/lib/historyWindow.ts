// Pure windowing math for the History list: uniform collapsed row height plus at most one expanded row.
export const DEFAULT_HISTORY_ROW_HEIGHT = 63;
export const DEFAULT_HISTORY_VIEWPORT_HEIGHT = 800;
export const HISTORY_WINDOW_OVERSCAN = 10;
export const HISTORY_WINDOW_EDGE_BUFFER = 3;

export interface HistoryWindowRange {
  start: number;
  end: number;
}

export interface HistoryWindowGeometry {
  start: number;
  end: number;
  topSpacer: number;
  bottomSpacer: number;
}

export interface HistoryWindowInput {
  itemCount: number;
  scrollTop: number;
  sectionTop: number;
  viewportHeight: number;
  rowHeight: number;
  openIndex: number;
  extraOpenHeight: number;
  overscan?: number;
}

// Top pixel offset of row `index` inside the list container.
export function computeRowTop(
  index: number,
  rowHeight: number,
  openIndex: number,
  extraOpenHeight: number,
): number {
  const extra = openIndex >= 0 && index > openIndex ? extraOpenHeight : 0;
  return index * rowHeight + extra;
}

// Maps a vertical pixel offset inside the list to the row index covering that offset.
export function rowIndexAtOffset(
  offset: number,
  itemCount: number,
  rowHeight: number,
  openIndex: number,
  extraOpenHeight: number,
): number {
  if (itemCount <= 0) return 0;
  if (offset <= 0) return 0;
  const safeRowHeight = Math.max(1, rowHeight);
  if (openIndex >= 0 && extraOpenHeight > 0) {
    const openEndCollapsed = (openIndex + 1) * safeRowHeight;
    if (offset >= openEndCollapsed) {
      if (offset < openEndCollapsed + extraOpenHeight) return openIndex;
      const adjusted = Math.floor((offset - extraOpenHeight) / safeRowHeight);
      return Math.min(itemCount - 1, Math.max(0, adjusted));
    }
  }
  return Math.min(itemCount - 1, Math.floor(offset / safeRowHeight));
}

// Computes the [start, end) slice to mount for the current scroll viewport.
export function computeVisibleWindowRange(input: HistoryWindowInput): HistoryWindowRange {
  const {
    itemCount,
    scrollTop,
    sectionTop,
    viewportHeight,
    rowHeight,
    openIndex,
    extraOpenHeight,
    overscan = HISTORY_WINDOW_OVERSCAN,
  } = input;
  if (itemCount <= 0) return { start: 0, end: 0 };
  const safeViewport = viewportHeight > 0 ? viewportHeight : DEFAULT_HISTORY_VIEWPORT_HEIGHT;
  const relTop = Math.max(0, scrollTop - sectionTop);
  const relBottom = Math.max(0, scrollTop + safeViewport - sectionTop);

  const firstVisible = rowIndexAtOffset(relTop, itemCount, rowHeight, openIndex, extraOpenHeight);
  const lastVisible = rowIndexAtOffset(relBottom, itemCount, rowHeight, openIndex, extraOpenHeight);

  return {
    start: Math.max(0, firstVisible - overscan),
    end: Math.min(itemCount, lastVisible + overscan + 1),
  };
}

// Returns true when scrolling has moved near or past the overscan edges of the current mounted range.
export function shouldShiftWindow(
  current: HistoryWindowRange,
  input: HistoryWindowInput,
  edgeBuffer = HISTORY_WINDOW_EDGE_BUFFER,
): boolean {
  const { itemCount, scrollTop, sectionTop, viewportHeight, rowHeight, openIndex, extraOpenHeight } = input;
  if (itemCount <= 0) return current.start !== 0 || current.end !== 0;
  if (current.end > itemCount || current.start > current.end) return true;
  const safeViewport = viewportHeight > 0 ? viewportHeight : DEFAULT_HISTORY_VIEWPORT_HEIGHT;
  const relTop = Math.max(0, scrollTop - sectionTop);
  const relBottom = Math.max(0, scrollTop + safeViewport - sectionTop);

  const firstVisible = rowIndexAtOffset(relTop, itemCount, rowHeight, openIndex, extraOpenHeight);
  const lastVisible = rowIndexAtOffset(relBottom, itemCount, rowHeight, openIndex, extraOpenHeight);

  const needTop = current.start > 0 && firstVisible < current.start + edgeBuffer;
  const needBottom = current.end < itemCount && lastVisible + 1 > current.end - edgeBuffer;
  const completelyOutside = firstVisible < current.start || lastVisible >= current.end;
  return needTop || needBottom || completelyOutside;
}

// Computes clamped [start, end) and exact top/bottom spacer heights so total scroll height never drifts.
export function computeSpacerGeometry(
  range: HistoryWindowRange,
  itemCount: number,
  rowHeight: number,
  openIndex: number,
  extraOpenHeight: number,
): HistoryWindowGeometry {
  if (itemCount <= 0) {
    return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0 };
  }
  const end = Math.min(itemCount, Math.max(0, range.end));
  const start = Math.min(end, Math.max(0, range.start));
  const openBefore = openIndex >= 0 && openIndex < start ? extraOpenHeight : 0;
  const openAfter = openIndex >= 0 && openIndex >= end ? extraOpenHeight : 0;
  return {
    start,
    end,
    topSpacer: start * rowHeight + openBefore,
    bottomSpacer: (itemCount - end) * rowHeight + openAfter,
  };
}
