import { describe, expect, it } from "vitest";
import { splitForFormatting } from "@main/text/formatChunks";

function makeSentence(words: number, prefix = "word", ending = "."): string {
  return `${Array.from({ length: words }, (_, index) => `${prefix}${index + 1}`).join(" ")}${ending}`;
}

describe("splitForFormatting", () => {
  it("returns a single chunk when word count is under 60", () => {
    const shortText = `${makeSentence(25, "alpha")} ${makeSentence(25, "beta")}`;
    expect(splitForFormatting(shortText)).toEqual([shortText]);
  });

  it("never splits transcripts containing enumeration cues", () => {
    const first = `First, ${makeSentence(30, "alpha")}`;
    const second = `Second, ${makeSentence(35, "beta")}`;
    const listed = `${first} ${second}`;
    expect(splitForFormatting(listed)).toEqual([listed]);

    const numbered = `Here is the plan. Number 1 ${makeSentence(30, "alpha")} Number 2 ${makeSentence(35, "beta")}`;
    expect(splitForFormatting(numbered)).toEqual([numbered]);

    const bulleted = `Shopping list bullet point ${makeSentence(30, "alpha")} Bullet point ${makeSentence(35, "beta")}`;
    expect(splitForFormatting(bulleted)).toEqual([bulleted]);

    const pointed = `Point one ${makeSentence(30, "alpha")} Point two ${makeSentence(35, "beta")}`;
    expect(splitForFormatting(pointed)).toEqual([pointed]);
  });

  it("returns a single chunk when there is no sentence boundary", () => {
    const singleRunOn = Array.from({ length: 75 }, (_, index) => `token${index + 1}`).join(" ");
    expect(splitForFormatting(singleRunOn)).toEqual([singleRunOn]);
  });

  it("avoids splitting on common abbreviations", () => {
    const first = `Dr. Smith met Mr. Patel and Mrs. Rao vs. Ms. Lee at St. Jude and Prof. Kumar ${makeSentence(30, "item")}`;
    const second = makeSentence(40, "next");
    const text = `${first} ${second}`;
    const chunks = splitForFormatting(text);

    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toBe(first);
    expect(chunks[1]).toBe(second);
  });

  it("avoids splitting mid-sentence on dotted initialisms and corporate/title abbreviations", () => {
    const first = `Meet at 5 p.m. tomorrow or e.g. Tuesday with Acme Inc. and U.S. Ops Ltd. etc. ${makeSentence(30, "alpha")}`;
    const second = `Also check i.e. 10 a.m. with Bob Jr. and Sr. Corp. reps ${makeSentence(35, "beta")}`;
    const chunks = splitForFormatting(`${first} ${second}`);

    expect(chunks).toEqual([first, second]);
  });

  it("preserves single newlines instead of collapsing them into spaces", () => {
    const first = `${makeSentence(20, "lineone")}\n${makeSentence(20, "linetwo")}`;
    const second = makeSentence(40, "next");
    const chunks = splitForFormatting(`${first} ${second}`);

    expect(chunks).toEqual([first, second]);
    expect(chunks[0]).toContain("\n");
  });

  it("supports question marks, exclamation marks, and Devanagari danda sentence boundaries", () => {
    const s1 = makeSentence(36, "question", "?");
    const s2 = makeSentence(36, "exclaim", "!");
    const s3 = makeSentence(36, "hindi", "।");
    const s4 = makeSentence(36, "final", ".");
    const chunks = splitForFormatting(`${s1} ${s2} ${s3} ${s4}`);

    expect(chunks).toEqual([s1, s2, s3, s4]);
  });

  it("caps output at 4 chunks and merges remaining sentences into the 4th chunk", () => {
    const sentences = Array.from({ length: 8 }, (_, index) => makeSentence(20, `s${index + 1}`));
    const chunks = splitForFormatting(sentences.join(" "));

    expect(chunks).toHaveLength(4);
    expect(chunks.join(" ")).toBe(sentences.join(" "));

    const manySentences = Array.from({ length: 12 }, (_, index) => makeSentence(20, `m${index + 1}`));
    const capped = splitForFormatting(manySentences.join(" "));

    expect(capped).toHaveLength(4);
    expect(capped.join(" ")).toBe(manySentences.join(" "));
  });

  it.each(["No wait, make it Tuesday.", "Sorry, I meant Tuesday.", "I mean Tuesday.", "Actually, Tuesday works better."])(
    "keeps a correction with the sentence before it (%s)",
    (correction) => {
      const filler = (count: number) => `${Array.from({ length: count }, (_, index) => `word${index}`).join(" ")}.`;
      const text = [filler(36), "Send the build on Monday.", correction, filler(36)].join(" ");
      // The first chunk is full after the Monday sentence or before it, so only the correction rule keeps the pair together.
      for (const lead of [36, 30]) {
        const chunks = splitForFormatting(text.replace(filler(36), filler(lead)));
        expect(chunks.length).toBeGreaterThan(1);
        expect(chunks.some((chunk) => chunk.includes("Monday.") && chunk.includes(correction))).toBe(true);
      }
    },
  );
});
