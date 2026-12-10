import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeepgramSttProvider } from "@main/providers/deepgram/deepgramStt";
import type { AudioClip } from "@shared/types";

const CLIP: AudioClip = {
  pcmData: [0.1, -0.1, 0.05],
  sampleRate: 16_000,
  durationSeconds: 1,
  rmsFrames: [0.05],
};

describe("DeepgramSttProvider", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({
      results: {
        channels: [{ alternatives: [{ transcript: "Hello Vaani", confidence: 0.99 }], detected_language: "en" }],
      },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("includes smart_format=true and encoded keyterms capped at 20 on nova-3", async () => {
    const hints = Array.from({ length: 25 }, (_, i) => `term ${i}`);
    hints[0] = "C++ / Vaani";

    await DeepgramSttProvider.transcribe(CLIP, {
      apiKey: "dg-key",
      model: "nova-3",
      language: "en",
      vocabularyHints: hints,
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const url = String(fetchMock.mock.calls[0]?.[0]);
    const parsed = new URL(url);
    expect(parsed.searchParams.get("model")).toBe("nova-3");
    expect(parsed.searchParams.get("smart_format")).toBe("true");
    expect(parsed.searchParams.get("language")).toBe("en");
    const keyterms = parsed.searchParams.getAll("keyterm");
    expect(keyterms).toHaveLength(20);
    expect(keyterms[0]).toBe("C++ / Vaani");
    expect(url).toContain(`keyterm=${encodeURIComponent("C++ / Vaani")}`);
  });

  it("includes smart_format=true and omits keyterms on nova-2", async () => {
    await DeepgramSttProvider.transcribe(CLIP, {
      apiKey: "dg-key",
      model: "nova-2",
      language: "auto",
      vocabularyHints: ["Vaani", "Deepgram"],
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const url = String(fetchMock.mock.calls[0]?.[0]);
    const parsed = new URL(url);
    expect(parsed.searchParams.get("model")).toBe("nova-2");
    expect(parsed.searchParams.get("smart_format")).toBe("true");
    expect(parsed.searchParams.get("detect_language")).toBe("true");
    expect(parsed.searchParams.getAll("keyterm")).toEqual([]);
  });
});
