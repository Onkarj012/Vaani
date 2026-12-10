import { afterEach, describe, expect, it, vi } from "vitest";
import type { AudioClip, RecorderCommand, RecorderLiveSegmentSubmission } from "@shared/types";

async function loadLiveRecorder(liveInsertionEnabled: boolean) {
  vi.resetModules();
  let onStart: ((command: RecorderCommand) => void) | undefined;
  let onStop: ((command: { sessionId: string }) => void) | undefined;
  type AudioProcessHandler = ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null;
  const processors: Array<{ onaudioprocess: AudioProcessHandler }> = [];

  const recorderApi = {
    onStartRecording: (callback: (command: RecorderCommand) => void) => { onStart = callback; return () => {}; },
    onStopRecording: (callback: (command: { sessionId: string }) => void) => { onStop = callback; return () => {}; },
    onAbortRecording: () => () => {},
    onSuspendRecording: () => () => {},
    onResumeRecording: () => () => {},
    onPauseCapture: () => () => {},
    onResumeCapture: () => () => {},
    onRecorderConfigChanged: () => () => {},
    getRecorderConfig: async () => ({ preWarmMic: false, liveInsertionEnabled }),
    reportRecorderReady: async () => {},
    reportRecorderStarted: vi.fn(async () => {}),
    reportAudioFrame: async () => {},
    reportRecorderFailure: vi.fn(async () => {}),
    reportRecorderSuspended: async () => {},
    submitAudioClip: vi.fn(async (_payload: { sessionId: string; clip: AudioClip }) => {}),
    submitLiveSegment: vi.fn(async (_payload: RecorderLiveSegmentSubmission) => {}),
    prepareRecordingInput: vi.fn(async () => null),
    restoreRecordingInput: vi.fn(async () => true),
    listAudioInputDevices: async () => [{ uid: "built-in", name: "Built-in Microphone", transportType: "built-in", isPhysical: true }],
    requestMicrophonePermission: async () => "granted" as const,
  };
  vi.stubGlobal("window", { __VAANI_RECORDER__: recorderApi });
  vi.stubGlobal("MediaStream", class {
    track = { onended: null, onmute: null, stop: vi.fn() };
    getTracks() { return [this.track]; }
    getAudioTracks() { return [{ getSettings: () => ({ echoCancellation: true }) }]; }
  });
  vi.stubGlobal("navigator", {
    mediaDevices: {
      enumerateDevices: async () => [{ kind: "audioinput", deviceId: "mic-1", label: "Built-in Microphone" }],
      getUserMedia: vi.fn(async () => new MediaStream()),
    },
  });
  vi.stubGlobal("AudioContext", class {
    sampleRate = 16_000;
    state = "running";
    destination = {};
    audioWorklet = { addModule: async () => { throw new Error("worklet unavailable"); } };
    createMediaStreamSource() { return { connect: () => {}, disconnect: () => {} }; }
    createScriptProcessor() {
      const processor = { onaudioprocess: null as AudioProcessHandler, connect: () => {}, disconnect: () => {} };
      processors.push(processor);
      return processor;
    }
    resume = async () => {};
    close = async () => {};
  });

  await import("@renderer/recorder/main");
  return {
    recorderApi,
    start: (sessionId: string) => onStart?.({ sessionId, config: { preWarmMic: false, liveInsertionEnabled } }),
    stop: (sessionId: string) => onStop?.({ sessionId }),
    feedMs: (durationMs: number, amplitude: number) => {
      // Push in 20ms blocks (320 samples @ 16kHz).
      const blocks = Math.round(durationMs / 20);
      for (let i = 0; i < blocks; i += 1) {
        processors.at(-1)?.onaudioprocess?.({
          inputBuffer: { getChannelData: () => new Float32Array(320).fill(amplitude) },
        });
      }
    },
  };
}

describe("renderer recorder live segmentation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("emits live segments at pauses and submits only remaining tail on stop when liveInsertionEnabled is true", async () => {
    const recorder = await loadLiveRecorder(true);
    recorder.start("live-1");
    await vi.waitFor(() => {
      recorder.feedMs(20, 0.08);
      expect(recorder.recorderApi.reportRecorderStarted).toHaveBeenCalledWith("live-1");
    });

    // Sentence 1 (1.4s voiced) + 700ms pause -> commits segment 0 during capture.
    recorder.feedMs(1_400, 0.08);
    recorder.feedMs(700, 0);

    await vi.waitFor(() => expect(recorder.recorderApi.submitLiveSegment).toHaveBeenCalledTimes(1));
    expect(recorder.recorderApi.submitLiveSegment.mock.calls[0]?.[0]).toMatchObject({
      sessionId: "live-1",
      segmentIndex: 0,
    });

    // Stop immediately with no second sentence -> submits minimal silent tail marker without failing.
    recorder.stop("live-1");
    await vi.waitFor(() => expect(recorder.recorderApi.submitAudioClip).toHaveBeenCalledTimes(1), { timeout: 2_000 });
    expect(recorder.recorderApi.reportRecorderFailure).not.toHaveBeenCalled();
    expect(recorder.recorderApi.submitAudioClip.mock.calls[0]?.[0].clip.pcmData.length).toBe(1);
  });

  it("never emits live segments when liveInsertionEnabled is false", async () => {
    const recorder = await loadLiveRecorder(false);
    recorder.start("batch-1");
    await vi.waitFor(() => {
      recorder.feedMs(20, 0.08);
      expect(recorder.recorderApi.reportRecorderStarted).toHaveBeenCalledWith("batch-1");
    });

    recorder.feedMs(1_400, 0.08);
    recorder.feedMs(700, 0);

    expect(recorder.recorderApi.submitLiveSegment).not.toHaveBeenCalled();
    recorder.stop("batch-1");
    await vi.waitFor(() => expect(recorder.recorderApi.submitAudioClip).toHaveBeenCalledTimes(1), { timeout: 2_000 });
  });
});
