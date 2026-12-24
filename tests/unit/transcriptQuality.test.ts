import { describe, expect, it } from "vitest";
import { decideTranscriptInsertion, finalizeTranscriptDecision } from "@main/transcriptQuality";
import type { TranscriptionQualityMetadata } from "@shared/types";

const quietClip = { rmsFrames: [0.0001, 0.0002, 0.0001] };
const speechClip = { rmsFrames: [0.03, 0.05, 0.04] };

function quality(patch: Partial<TranscriptionQualityMetadata>): TranscriptionQualityMetadata {
  return {
    provider: "test",
    attemptCount: 1,
    supportsConfidence: true,
    transcriptLength: 8,
    ...patch,
  };
}

describe("decideTranscriptInsertion", () => {
  it("retries common silence hallucinations on quiet audio", () => {
    expect(decideTranscriptInsertion("thank you", quietClip)).toEqual({
      action: "retry",
      reason: "common-silence-hallucination",
    });
    expect(decideTranscriptInsertion("sorry", quietClip).action).toBe("retry");
  });

  it("allows a high-energy valid politeness phrase", () => {
    expect(decideTranscriptInsertion("thank you", speechClip)).toEqual({
      action: "insert",
      reason: "passed",
    });
  });

  it("rejects empty clips and single-letter fragments", () => {
    expect(decideTranscriptInsertion("", speechClip).action).toBe("reject");
    expect(decideTranscriptInsertion("l", speechClip)).toEqual({
      action: "reject",
      reason: "single-letter-fragment",
    });
  });

  it("retries provider low-confidence output", () => {
    expect(decideTranscriptInsertion("hello", speechClip, quality({ confidence: 0.2 }))).toEqual({
      action: "retry",
      reason: "provider-low-confidence",
    });
    expect(decideTranscriptInsertion("hello", speechClip, quality({ noSpeechProbability: 0.8 }))).toEqual({
      action: "retry",
      reason: "provider-no-speech-probability",
    });
  });

  it("handles per-segment and clearly voiced no-speech probabilities", () => {
    expect(decideTranscriptInsertion(
      "this is a normal speech transcript",
      speechClip,
      quality({ noSpeechProbability: 0.93, segmentNoSpeechProbabilities: [0, 0, 0, 0, 0, 0.93] }),
    )).toEqual({
      action: "insert",
      reason: "passed",
    });

    expect(decideTranscriptInsertion(
      "hello",
      speechClip,
      quality({ noSpeechProbability: 0.9, segmentNoSpeechProbabilities: [0.8, 0.9] }),
    )).toEqual({
      action: "retry",
      reason: "provider-no-speech-probability",
    });

    const eightWords = "we need to check the audio transcription pipeline";
    expect(decideTranscriptInsertion(
      eightWords,
      speechClip,
      quality({ noSpeechProbability: 0.8, segmentNoSpeechProbabilities: [0.8], avgLogprob: -0.43 }),
    )).toEqual({
      action: "insert",
      reason: "passed",
    });

    expect(decideTranscriptInsertion(
      eightWords,
      quietClip,
      quality({ noSpeechProbability: 0.8, segmentNoSpeechProbabilities: [0.8], avgLogprob: -0.43 }),
    )).toEqual({
      action: "retry",
      reason: "provider-no-speech-probability",
    });

    expect(decideTranscriptInsertion(
      eightWords,
      speechClip,
      quality({ noSpeechProbability: 0.8, segmentNoSpeechProbabilities: [0.8], avgLogprob: -1.1 }),
    )).toEqual({
      action: "retry",
      reason: "provider-no-speech-probability",
    });

    expect(decideTranscriptInsertion(
      "Thank you.",
      speechClip,
      quality({ noSpeechProbability: 0.8, segmentNoSpeechProbabilities: [0.8] }),
    )).toEqual({
      action: "retry",
      reason: "common-silence-hallucination",
    });
  });

  it("converts exhausted retries into an insert decision", () => {
    expect(finalizeTranscriptDecision({ action: "retry", reason: "quiet-short-fragment" })).toEqual({
      action: "insert",
      reason: "quiet-short-fragment",
    });
  });

  it("saves retry-exhausted no-speech decisions without insertion", () => {
    expect(finalizeTranscriptDecision({ action: "retry", reason: "common-silence-hallucination" })).toEqual({
      action: "save",
      reason: "common-silence-hallucination",
    });
    expect(finalizeTranscriptDecision({ action: "retry", reason: "known-hallucination-phrase" })).toEqual({
      action: "save",
      reason: "known-hallucination-phrase",
    });
    expect(finalizeTranscriptDecision({ action: "retry", reason: "provider-no-speech-probability" })).toEqual({
      action: "save",
      reason: "provider-no-speech-probability",
    });
  });

  it("inserts retry-exhausted genuine low-confidence speech", () => {
    expect(finalizeTranscriptDecision({ action: "retry", reason: "provider-low-confidence" })).toEqual({
      action: "insert",
      reason: "provider-low-confidence",
    });
  });

  it("does not insert known hallucination phrases", () => {
    const decision = decideTranscriptInsertion("ご視聴ありがとうございました", quietClip);

    expect(decision).toEqual({
      action: "retry",
      reason: "known-hallucination-phrase",
    });
    expect(finalizeTranscriptDecision(decision)).toEqual({
      action: "save",
      reason: "known-hallucination-phrase",
    });
  });

  it("does not reject non-Latin speech solely because the audio is quiet", () => {
    expect(decideTranscriptInsertion("こんにちは 世界 今日は テスト です", quietClip)).toEqual({
      action: "insert",
      reason: "passed",
    });
  });

  it("allows known outro phrases when audio quality indicates real speech", () => {
    expect(decideTranscriptInsertion("thanks for watching the demo", speechClip)).toEqual({
      action: "insert",
      reason: "passed",
    });
  });
});

describe("vocabulary hint echo", () => {
  const hints = ["Vaani", "Onkar", "CLAUDE.md", "Unslop", "Sol"];
  const speech = { rmsFrames: new Array(50).fill(0.1) };
  const clear = { provider: "groq", attemptCount: 1, supportsConfidence: true, transcriptLength: 30, avgLogprob: -0.1 };
  const unclear = { ...clear, avgLogprob: -0.7 };

  it("holds back a transcript that is only the hint list when the audio was unclear", () => {
    expect(decideTranscriptInsertion("Onkar, CLAUDE.md, Unslop, Sol.", speech, unclear, hints)).toEqual({ action: "retry", reason: "vocabulary-hint-echo" });
    expect(finalizeTranscriptDecision({ action: "retry", reason: "vocabulary-hint-echo" }).action).toBe("save");
  });

  it("inserts a clear dictation of three or more dictionary words", () => {
    expect(decideTranscriptInsertion("Onkar, CLAUDE.md, Unslop, Sol.", speech, clear, hints).action).toBe("insert");
    expect(decideTranscriptInsertion("Vaani, Onkar, Sol", speech, clear, hints).action).toBe("insert");
  });

  it("needs unclear audio before holding back a two-term echo", () => {
    const names = ["Onkar", "Jadhav"];
    expect(decideTranscriptInsertion("Onkar Jadhav", speech, { provider: "groq", attemptCount: 1, supportsConfidence: true, transcriptLength: 12, avgLogprob: -0.1 }, names).action).toBe("insert");
    expect(decideTranscriptInsertion("Onkar Jadhav", speech, { provider: "groq", attemptCount: 1, supportsConfidence: true, transcriptLength: 12, avgLogprob: -0.7 }, names).action).toBe("retry");
  });

  it("finds an echo when a shorter hint is a prefix of a longer one", () => {
    expect(decideTranscriptInsertion("New York, Vaani, Onkar", speech, unclear, ["New", "New York", "Vaani", "Onkar"]).action).toBe("retry");
  });

  it("inserts a single spoken hint word or real speech with hint words", () => {
    expect(decideTranscriptInsertion("Vaani.", speech, undefined, hints).action).toBe("insert");
    expect(decideTranscriptInsertion("Onkar opened CLAUDE.md today", speech, undefined, hints).action).toBe("insert");
  });
});
