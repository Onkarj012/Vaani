import { describe, expect, it } from "vitest";
import { growRowBatch, hasMoreRows, isBeyondFirstBatch, resetRowBatch, ROW_BATCH_SIZE, visibleRows } from "@renderer/hooks/useBatchedRows";

const items = Array.from({ length: 250 }, (_, index) => ({ id: `row-${index}`, text: `Row ${index} Match` }));

describe("history row batching", () => {
  it("doubles the rendered count each time the end of the list is reached", () => {
    const first = growRowBatch({ query: "", count: ROW_BATCH_SIZE }, "");
    expect(first.count).toBe(ROW_BATCH_SIZE * 2);
    const second = growRowBatch(first, "");
    expect(second.count).toBe(ROW_BATCH_SIZE * 4);
  });

  it("stops doubling at 400 rows and then adds 400 per step", () => {
    const at800 = { query: "", count: 800 };
    expect(growRowBatch(at800, "").count).toBe(1200);
  });

  it("starts again from the first batch when the query changes, even after returning to an old query", () => {
    const grown = { query: "", count: ROW_BATCH_SIZE * 3 };
    const typed = resetRowBatch(grown, "marker");
    expect(typed.count).toBe(ROW_BATCH_SIZE);
    expect(resetRowBatch(typed, "").count).toBe(ROW_BATCH_SIZE);
  });

  it("counts every match, not only the rows on screen", () => {
    const matches = items.filter((item) => item.text.toLowerCase().includes("match"));
    expect(matches).toHaveLength(250);
    expect(hasMoreRows(matches.length, ROW_BATCH_SIZE)).toBe(true);
    expect(hasMoreRows(matches.length, 250)).toBe(false);
  });

  it("renders every row up to a pinned row so the list has no gap", () => {
    const shown = visibleRows(items, ROW_BATCH_SIZE, (item) => item.id === "row-150");
    expect(shown).toHaveLength(151);
    expect(shown.at(-1)?.id).toBe("row-150");
  });

  it("marks a group as entering by scroll only past the first batch", () => {
    expect(isBeyondFirstBatch(ROW_BATCH_SIZE - 1)).toBe(false);
    expect(isBeyondFirstBatch(ROW_BATCH_SIZE)).toBe(true);
  });
});
