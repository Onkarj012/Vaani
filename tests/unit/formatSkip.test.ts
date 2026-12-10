import { describe, expect, it } from "vitest";
import { isAlreadyClean } from "@main/text/formatSkip";

describe("isAlreadyClean", () => {
  it("returns true for clean 4 to 8 word transcripts", () => {
    expect(isAlreadyClean("please send the report", ["um", "uh"])).toBe(true);
    expect(isAlreadyClean("Please send the quarterly report before Friday morning", ["um", "uh"])).toBe(true);
  });

  it("returns false outside the 4 to 8 word range", () => {
    expect(isAlreadyClean("one two three", [])).toBe(false);
    expect(isAlreadyClean("one two three four five six seven eight nine", [])).toBe(false);
  });

  it("returns false when active fillers or hesitation words are present", () => {
    expect(isAlreadyClean("um please send the report", ["um", "uh"])).toBe(false);
    expect(isAlreadyClean("Please HMM send the report", [])).toBe(false);
    expect(isAlreadyClean("please like send the report", ["like"])).toBe(false);
    // Substring inside another word should not falsely trigger whole-word filler matching.
    expect(isAlreadyClean("summer schedule looks good today", ["um"])).toBe(true);
  });

  it("returns false for adjacent repeated words or 2-3 word repeated phrases", () => {
    expect(isAlreadyClean("please send send the report", [])).toBe(false);
    expect(isAlreadyClean("on the, on the table", [])).toBe(false);
    expect(isAlreadyClean("we need to we need to ship", [])).toBe(false);
  });

  it("returns false for self-correction cues", () => {
    expect(isAlreadyClean("send Monday sorry Tuesday morning", [])).toBe(false);
    expect(isAlreadyClean("meet at two I mean three", [])).toBe(false);
    expect(isAlreadyClean("send it today no, wait tomorrow", [])).toBe(false);
    expect(isAlreadyClean("actually send the other draft", [])).toBe(false);
    expect(isAlreadyClean("send Monday, no, Tuesday morning", [])).toBe(false);
    expect(isAlreadyClean("scratch that send the new file", [])).toBe(false);
  });

  it("returns false for enumeration or layout cues", () => {
    expect(isAlreadyClean("first send the updated report", [])).toBe(false);
    expect(isAlreadyClean("point one send the report", [])).toBe(false);
    expect(isAlreadyClean("item 1 send the report", [])).toBe(false);
    expect(isAlreadyClean("number one send the report", [])).toBe(false);
    expect(isAlreadyClean("new line send the report", [])).toBe(false);
    expect(isAlreadyClean("new paragraph send the report", [])).toBe(false);
    expect(isAlreadyClean("bullet send the updated report", [])).toBe(false);
  });

  it("returns false for Devanagari or cut-off words", () => {
    expect(isAlreadyClean("कल सुबह की मीटिंग है", [])).toBe(false);
    expect(isAlreadyClean("the formatting is po- bad today", [])).toBe(false);
    expect(isAlreadyClean("the formatting is trans-- bad today", [])).toBe(false);
  });
});
