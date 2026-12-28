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

// These sentences are changed today and should not be. When a fix makes one fail here, move it to keep-unchanged.json.
describe("text that cleanup still changes by mistake", () => {
  it.each(readFixture<{ text: string; today: string }[]>("keep-unchanged-known-bugs"))("$text", ({ text, today }) => {
    expect(afterModel(removeSpeechNoise(text))).toBe(today);
  });
});
