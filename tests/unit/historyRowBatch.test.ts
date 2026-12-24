import { describe, expect, it } from "vitest";
import { growRowBatch, hasMoreRows, isBeyondFirstBatch, ROW_BATCH_SIZE, rowBatchCount, visibleRows } from "@renderer/hooks/useBatchedRows";

const items = Array.from({ length: 250 }, (_, index) => ({ id: `row-${index}`, text: `Row ${index} Match` }));

describe("history row batching", () => {
  it("grows the rendered batch by one batch when the end of the list is reached", () => {
    const grown = growRowBatch({ query: "", count: ROW_BATCH_SIZE }, "");
    expect(rowBatchCount(grown, "")).toBe(ROW_BATCH_SIZE * 2);
  });

  it("starts again from the first batch when the query changes", () => {
    const grown = { query: "", count: ROW_BATCH_SIZE * 2 };
    expect(rowBatchCount(grown, "marker")).toBe(ROW_BATCH_SIZE);
  });

  it("counts every match, not only the rows on screen", () => {
    const matches = items.filter((item) => item.text.toLowerCase().includes("match"));
    expect(matches).toHaveLength(250);
    expect(hasMoreRows(matches.length, ROW_BATCH_SIZE)).toBe(true);
    expect(hasMoreRows(matches.length, 250)).toBe(false);
  });

  it("keeps a row being edited or expanded rendered when it sits past the batch", () => {
    const shown = visibleRows(items, ROW_BATCH_SIZE, (item) => item.id === "row-150");
    expect(shown).toHaveLength(ROW_BATCH_SIZE + 1);
    expect(shown.at(-1)?.id).toBe("row-150");
  });

  it("marks a group as entering by scroll only past the first batch", () => {
    expect(isBeyondFirstBatch(ROW_BATCH_SIZE - 1)).toBe(false);
    expect(isBeyondFirstBatch(ROW_BATCH_SIZE)).toBe(true);
  });
});
