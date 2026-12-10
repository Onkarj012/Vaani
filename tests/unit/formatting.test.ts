import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@shared/defaults";
import {
  buildFormattingPrompt,
  FORMATTING_PROMPT,
  STRICT_FORMATTING_PROMPT,
  styleRule,
} from "@main/providers/formatting-constants";
import { cleanupText } from "@main/text/cleanup";
import { TranscriptionService } from "@main/transcription";

function jsonFetchResponse(content: string): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content } }],
  }), { status: 200 });
}

async function formatTranscriptWithGroq(apiKey: string, rawText: string): Promise<string> {
  const service = new TranscriptionService(() => ({
    ...DEFAULT_SETTINGS,
    formattingProvider: "groq-llm",
    groqApiKey: apiKey,
  }));
  return service.formatTranscript(rawText);
}

describe("formatTranscript", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("skips the LLM call for text shorter than the minimum word count", async () => {
    const result = await formatTranscriptWithGroq("test-key", "Hello world.");

    expect(result).toBe("Hello world.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects list numbers the speaker never said, matching the service's final guard", async () => {
    fetchMock.mockImplementation(async () => jsonFetchResponse(
      "There are a few things about my project that I need. It is as follows the checklist.\n\n1. Keep UI\n2. Fix transcription\n3. And change the AI prompt",
    ));

    const rawText = "There are a few things about my project that I need. It is as follows the checklist. Keep UI, fix transcription, and change the AI prompt.";
    const result = await formatTranscriptWithGroq("test-key", rawText);

    // Added numbers with no spoken cue are added words. The strict retry gets the same reply, so the text stays as spoken.
    expect(result).toBe(rawText);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("formats cue-driven list text through the chat model", async () => {
    fetchMock.mockResolvedValueOnce(jsonFetchResponse("Project checklist:\n\n1. Fix transcription.\n2. Improve API prompt."));

    const result = await formatTranscriptWithGroq("test-key", "Project checklist. Number 1. Fix transcription. Number 2. Improve API prompt.");

    expect(result).toBe("Project checklist:\n\n1. Fix transcription.\n2. Improve API prompt.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: "user",
        content: expect.stringContaining("<transcript>\nProject checklist. Number 1. Fix transcription. Number 2. Improve API prompt.\n</transcript>"),
      }),
    ]));
  });

  it("falls back to raw text when the LLM response is empty", async () => {
    fetchMock.mockResolvedValueOnce(jsonFetchResponse(""));

    const rawText = "Shopping list. Bullet point. Apple. Bullet point. Bread.";
    const result = await formatTranscriptWithGroq("test-key", rawText);

    expect(result).toBe(rawText);
  });

  it("retries with a stricter prompt when the first pass drops context", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonFetchResponse("Project Checklist\n\n1. Fixed transcription\n2. Improved prompt\n3. Leave UI"))
      .mockResolvedValueOnce(jsonFetchResponse("I have some project checklist. The items are as follows.\n\n1. Fixed transcription\n2. Improved prompt\n3. Leave UI"));

    const rawText = "I have some project checklist. The items are as follows. Fixed transcription, improved prompt, leave UI.";
    const result = await formatTranscriptWithGroq("test-key", rawText);

    // The retry still adds unspoken list numbers, so it is rejected too.
    expect(result).toBe(rawText);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to raw text when the formatter answers like an assistant", async () => {
    fetchMock.mockImplementation(async () => jsonFetchResponse(
      "I'll review the transcript. Please provide the raw transcript, and I'll format it according to the rules.",
    ));

    const rawText = "I got the formatting working. However, there is a problem. I didn't just say project checklist at start.";
    const result = await formatTranscriptWithGroq("test-key", rawText);

    expect(result).toBe(rawText);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects assistant-style replies that start with 'I will format'", async () => {
    fetchMock.mockImplementation(async () => jsonFetchResponse(
      "I will format the transcript as requested. Please provide the raw transcript.",
    ));

    const rawText = "A few bugs that are still not resolved. Number 1. The text is not formatted correctly.";
    const result = await formatTranscriptWithGroq("test-key", rawText);

    expect(result).toBe(rawText);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to raw text when the formatter invents a large template", async () => {
    const hallucinated = "Checklist\n----------\n\n1. Review project timeline\n2. Meet with team to discuss progress\n3. Update project management software\n4. Conduct quality assurance testing\n5. Launch project";
    fetchMock.mockImplementation(async () => jsonFetchResponse(hallucinated));

    const rawText = "There is a few things about my project that I need. It is as following the checklist. Keep UI, fix transcription, and change the AI prompt.";
    const result = await formatTranscriptWithGroq("test-key", rawText);

    expect(result).toBe(rawText);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps plain formatting prompt identical to baseline and appends style rules for non-plain presets", () => {
    const plainPrompt = buildFormattingPrompt({ text: "hello world", fillerWords: ["um"], stylePreset: "plain" });
    const unsetPrompt = buildFormattingPrompt({ text: "hello world", fillerWords: ["um"] });
    expect(plainPrompt).toBe(`${FORMATTING_PROMPT}\n\nFiller words you may delete wherever they occur: um.`);
    expect(unsetPrompt).toBe(plainPrompt);
    expect(styleRule("plain")).toBeNull();
    expect(styleRule(undefined)).toBeNull();

    for (const style of ["developer", "casual", "email", "formal"] as const) {
      const rule = styleRule(style);
      expect(rule).toBeTruthy();
      const normal = buildFormattingPrompt({ text: "hello world", fillerWords: [], stylePreset: style });
      const strict = buildFormattingPrompt({ text: "hello world", fillerWords: [], stylePreset: style, strict: true });
      expect(normal).toBe(`${FORMATTING_PROMPT}\n\n${rule}`);
      expect(strict).toBe(`${STRICT_FORMATTING_PROMPT}\n\n${rule}`);
    }
  });

  it("does not smart-skip already-clean short transcripts when stylePreset is non-plain", async () => {
    fetchMock.mockResolvedValueOnce(jsonFetchResponse("Please send the updated report."));
    const service = new TranscriptionService(() => ({
      ...DEFAULT_SETTINGS,
      formattingProvider: "groq-llm",
      groqApiKey: "test-key",
    }));

    const skippedPlain = await service.formatTranscriptDetailed("Please send the updated report.", { stylePreset: "plain" });
    expect(skippedPlain.formatterStatus).toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();

    const formattedEmail = await service.formatTranscriptDetailed("Please send the updated report.", { stylePreset: "email" });
    expect(formattedEmail.formatterStatus).toBe("ran");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("skips trailing period in cleanupText for single non-question sentences in casual and developer styles", () => {
    expect(cleanupText({ rawText: "sounds good", settings: { ...DEFAULT_SETTINGS, stylePreset: "casual" } })).toBe("Sounds good");
    expect(cleanupText({ rawText: "git status", settings: { ...DEFAULT_SETTINGS, stylePreset: "developer" } })).toBe("Git status");
    // Questions keep "?".
    expect(cleanupText({ rawText: "how are you", settings: { ...DEFAULT_SETTINGS, stylePreset: "casual" } })).toBe("How are you?");
    expect(cleanupText({ rawText: "where is the config", settings: { ...DEFAULT_SETTINGS, stylePreset: "developer" } })).toBe("Where is the config?");
    // Multi-sentence keeps trailing period.
    expect(cleanupText({ rawText: "first sentence. second sentence", settings: { ...DEFAULT_SETTINGS, stylePreset: "casual" } })).toBe("First sentence. Second sentence.");
    expect(cleanupText({ rawText: "first step. second step", settings: { ...DEFAULT_SETTINGS, stylePreset: "developer" } })).toBe("First step. Second step.");
    // Plain, formal, and email keep trailing period on single sentences.
    for (const style of ["plain", "formal", "email"] as const) {
      expect(cleanupText({ rawText: "sounds good", settings: { ...DEFAULT_SETTINGS, stylePreset: style } })).toBe("Sounds good.");
    }
  });

  it("preserves email greeting commas, body paragraphs, and sign-off line breaks in email style", () => {
    const emailSettings = { ...DEFAULT_SETTINGS, stylePreset: "email" as const };
    expect(cleanupText({
      rawText: "Hi Priya,\n\nThanks for sending the deck. I will review it tomorrow.\n\nThanks,\nOnkar",
      settings: emailSettings,
    })).toBe("Hi Priya,\n\nThanks for sending the deck. I will review it tomorrow.\n\nThanks,\nOnkar");

    expect(cleanupText({
      rawText: "Hi Priya,\nThanks for the deck.\nThanks,\nOnkar",
      settings: emailSettings,
    })).toBe("Hi Priya,\nThanks for the deck.\nThanks,\nOnkar");

    expect(cleanupText({
      rawText: "Dear Dr. Smith,\n\nPlease see the attached summary.\n\nBest regards,\nPriya Patel",
      settings: emailSettings,
    })).toBe("Dear Dr. Smith,\n\nPlease see the attached summary.\n\nBest regards,\nPriya Patel");
  });

  it("preserves casual and developer single-sentence line style across multiline input", () => {
    expect(cleanupText({
      rawText: "sounds good\nsee you then",
      settings: { ...DEFAULT_SETTINGS, stylePreset: "casual" },
    })).toBe("Sounds good\nSee you then");

    expect(cleanupText({
      rawText: "check config\nrun tests",
      settings: { ...DEFAULT_SETTINGS, stylePreset: "developer" },
    })).toBe("Check config\nRun tests");
  });
});
