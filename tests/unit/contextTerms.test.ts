import { describe, expect, it } from "vitest";
import { extractContextTerms } from "@main/context/contextTerms";

describe("extractContextTerms", () => {
  it("returns empty array for null, undefined, or empty input", () => {
    expect(extractContextTerms(null)).toEqual([]);
    expect(extractContextTerms(undefined)).toEqual([]);
    expect(extractContextTerms("")).toEqual([]);
    expect(extractContextTerms("   \n\t  ")).toEqual([]);
  });

  it("keeps camelCase, PascalCase, snake_case, kebab-case, filenames, and mid-sentence proper nouns", () => {
    const text = [
      "The team updated useEffect and TranscriptionService today.",
      "Please check CLAUDE.md, transcription.ts, and package.json for snake_case and stop-tail or kebab-case.",
      "Also send to Priya today.",
    ].join(" ");

    const terms = extractContextTerms(text);
    expect(terms).toEqual([
      "useEffect",
      "TranscriptionService",
      "CLAUDE.md",
      "transcription.ts",
      "package.json",
      "snake_case",
      "stop-tail",
      "kebab-case",
      "Priya",
    ]);
  });

  it("drops sentence-start and line-start capitalized words", () => {
    const text = "The quick update works.\nNext line starts here. Send it to Rohan.";
    expect(extractContextTerms(text)).toEqual(["Rohan"]);
  });

  it("drops emails, URLs, digits, versions, short/long strings, and secrets", () => {
    const text = [
      "Contact user@x.com or visit https://example.com/FooBar and www.example.org/SomePath.",
      "Ignore v2.3, foo2, ab, and " + "x".repeat(41) + ".",
      "Also drop 32-char tokens AbCdEfGhIjKlMnOpQrStUvWxYzAbCdEf",
      "and sk-AbCdEfGhIjKlMnOpQrStUvWxYz",
      "and gsk_AbCdEfGhIjKlMnOpQrStUvWxYz",
      "and ghp_AbCdEfGhIjKlMnOpQrStUvWxYz.",
      "Keep Vaani.",
    ].join(" ");

    expect(extractContextTerms(text)).toEqual(["Vaani"]);
  });

  it("inspects only the last 2000 characters", () => {
    const oldPart = "Check EarlyIdentifier and OldFile.ts. ";
    const padding = "filler word ".repeat(200);
    const tail = "Update RecentIdentifier in recent_file.ts.";
    const combined = `${oldPart}${padding}${tail}`;
    expect(combined.length).toBeGreaterThan(2000);

    const terms = extractContextTerms(combined);
    expect(terms).toContain("RecentIdentifier");
    expect(terms).toContain("recent_file.ts");
    expect(terms).not.toContain("EarlyIdentifier");
    expect(terms).not.toContain("OldFile.ts");
  });

  it("caps at 12 terms and deduplicates case-insensitively including existing dictionary terms", () => {
    const identifiers = Array.from({ length: 18 }, (_, i) => {
      const letter = String.fromCharCode(65 + i);
      return `myTerm${letter}${letter}Val`;
    });
    const text = `Use useEffect, useeffect, and ${identifiers.join(" ")}.`;

    const terms = extractContextTerms(text, ["useEffect", "MYTERMAaVal"]);
    expect(terms).toHaveLength(12);
    expect(terms).not.toContain("useEffect");
    expect(terms).not.toContain("useeffect");
    expect(terms).not.toContain("myTermAAVal");
    expect(terms[0]).toBe("myTermBBVal");
  });

  it("masks secret and password values next to labels and drops secret-named identifiers", () => {
    expect(extractContextTerms("Password: HunterTwo and myPassword is CorrectHorse")).toEqual([]);
    expect(extractContextTerms("token=MySecretVal api_key: MyApiKey passcode is SecretPhrase")).toEqual([]);
    expect(extractContextTerms("Check userPassword, auth_token, clientSecret, and myApiKey in Vaani.")).toEqual(["Vaani"]);
    expect(extractContextTerms("Set Password: HunterTwo. Then open Vaani.")).toEqual(["Vaani"]);
  });

  it("masks bare-domain URLs with paths while keeping filenames and repo file paths", () => {
    expect(extractContextTerms("example.com/secret/Path")).toEqual([]);
    expect(extractContextTerms("Visit api.example.co.uk/v1/AuthToken. Check Vaani.")).toEqual(["Vaani"]);
    expect(extractContextTerms("check CLAUDE.md and src/transcription.ts")).toEqual(["CLAUDE.md", "transcription.ts"]);
  });
});
