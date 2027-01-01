import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanupText, removeSpeechNoise } from "@main/text/cleanup";
import { DEFAULT_SETTINGS } from "@shared/defaults";

const readFixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8")) as T;

const afterModel = (text: string): string => cleanupText({ rawText: text, settings: DEFAULT_SETTINGS, skipCorrections: true });

// The two ways a dictation reaches the cursor with cleanup on.
const PATHS: [string, (text: string) => string][] = [
  ["after the cleanup model", afterModel],
  ["without the cleanup model", (text) => afterModel(removeSpeechNoise(text))],
];

describe("text that cleanup must not change", () => {
  for (const [group, sentences] of Object.entries(readFixture<Record<string, string[]>>("keep-unchanged"))) {
    it.each(sentences)(`${group}: %s`, (text) => {
      for (const [path, clean] of PATHS) {
        expect(clean(text), path).toBe(text);
        // Speech services often leave out the final mark. Cleanup adds it back and changes nothing else.
        expect(clean(text.replace(/[.?]$/, "")), `${path}, no final mark`).toBe(text);
      }
    });
  }
});

// The rules that leave abbreviations and "Uh-huh" alone must not switch off the normal cleanup next to them.
describe("text that cleanup must still fix", () => {
  it.each([
    ["it works. and it is fast", "It works. And it is fast."],
    ["ask Dr. smith", "Ask Dr. Smith."],
    ["we picked plan b. then we left", "We picked plan b. Then we left."],
    ["uh, I think so", "I think so."],
    ["that works , thanks .", "That works, thanks."],
  ])("%s", (spoken, written) => {
    expect(afterModel(removeSpeechNoise(spoken))).toBe(written);
  });
});
