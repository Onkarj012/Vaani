import { describe, expect, it } from "vitest";
import { isAlreadyClean } from "@main/text/formatSkip";

describe("isAlreadyClean", () => {
  it("returns true for clean 4 to 8 word STT-formatted transcripts", () => {
    expect(isAlreadyClean("Send the report to Priya today.", ["um", "uh"])).toBe(true);
    expect(isAlreadyClean("Please send the quarterly report before Friday morning.", ["um", "uh"])).toBe(true);
    expect(isAlreadyClean("Send the API report to Priya.", ["um", "uh"])).toBe(true);
    expect(isAlreadyClean("I'll send the report today.", ["um", "uh"])).toBe(true);
    expect(isAlreadyClean("We were ready to ship today.", ["um", "uh"])).toBe(true);
  });

  it("returns false when capitalization, punctuation, i, contractions, or Title Case need formatting", () => {
    expect(isAlreadyClean("Please Send The Report To Priya Today.", [])).toBe(false);
    expect(isAlreadyClean("Can i send the report today?", [])).toBe(false);
    expect(isAlreadyClean("Tomorrow i'll send the report.", [])).toBe(false);
    expect(isAlreadyClean("I dont think we can ship.", [])).toBe(false);
    expect(isAlreadyClean("Send the report to Priya today", [])).toBe(false);
    expect(isAlreadyClean("hey priya can you call me", [])).toBe(false);
  });

  it("returns false outside the 4 to 8 word range", () => {
    expect(isAlreadyClean("One two three.", [])).toBe(false);
    expect(isAlreadyClean("One two three four five six seven eight nine.", [])).toBe(false);
  });

  it("returns false when active fillers or hesitation words are present", () => {
    expect(isAlreadyClean("Um please send the report.", ["um", "uh"])).toBe(false);
    expect(isAlreadyClean("Please HMM send the report.", [])).toBe(false);
    expect(isAlreadyClean("Please like send the report.", ["like"])).toBe(false);
    // Substring inside another word should not falsely trigger whole-word filler matching.
    expect(isAlreadyClean("Summer schedule looks good today.", ["um"])).toBe(true);
  });

  it("returns false for adjacent repeated words or 2-3 word repeated phrases", () => {
    expect(isAlreadyClean("Please send send the report.", [])).toBe(false);
    expect(isAlreadyClean("On the, on the table.", [])).toBe(false);
    expect(isAlreadyClean("We need to we need to ship.", [])).toBe(false);
  });

  it("returns false for self-correction cues", () => {
    expect(isAlreadyClean("Send Monday sorry Tuesday morning.", [])).toBe(false);
    expect(isAlreadyClean("Meet at two I mean three.", [])).toBe(false);
    expect(isAlreadyClean("Send it today no, wait tomorrow.", [])).toBe(false);
    expect(isAlreadyClean("Actually send the other draft.", [])).toBe(false);
    expect(isAlreadyClean("Send Monday, no, Tuesday morning.", [])).toBe(false);
    expect(isAlreadyClean("Scratch that send the new file.", [])).toBe(false);
  });

  it("returns false for enumeration or layout cues", () => {
    expect(isAlreadyClean("First send the updated report.", [])).toBe(false);
    expect(isAlreadyClean("Point one send the report.", [])).toBe(false);
    expect(isAlreadyClean("Item 1 send the report.", [])).toBe(false);
    expect(isAlreadyClean("Number one send the report.", [])).toBe(false);
    expect(isAlreadyClean("New line send the report.", [])).toBe(false);
    expect(isAlreadyClean("New paragraph send the report.", [])).toBe(false);
    expect(isAlreadyClean("Bullet send the updated report.", [])).toBe(false);
  });

  it("returns false for Devanagari or cut-off words", () => {
    expect(isAlreadyClean("कल सुबह की मीटिंग है।", [])).toBe(false);
    expect(isAlreadyClean("The formatting is po- bad today.", [])).toBe(false);
    expect(isAlreadyClean("The formatting is trans-- bad today.", [])).toBe(false);
  });
});
