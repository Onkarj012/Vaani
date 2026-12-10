import { afterEach, describe, expect, it, vi } from "vitest";
import type { RecorderCommand, RecorderLiveSegmentSubmission, RecorderSubmission } from "@shared/types";

async function loadLiveRecorder(liveInsertionEnabled: boolean, sampleRate = 16_000, useWorklet = false) {
  vi.resetModules();
  let onStart: ((command: RecorderCommand) => void) | undefined;
  let onStop: ((command: { sessionId: string }) => void) | undefined;
  type AudioProcessHandler = ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null;
  const processors: Array<{ onaudioprocess: AudioProcessHandler }> = [];
  const workletNodes: Array<{ port: { onmessage: ((event: MessageEvent<Float32Array>) => void) | null } }> = [];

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
    submitAudioClip: vi.fn(async (_payload: RecorderSubmission) => {}),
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
  vi.stubGlobal("AudioWorkletNode", class {
    port = { onmessage: null as ((event: MessageEvent<Float32Array>) => void) | null };
    constructor() {
      workletNodes.push(this);
    }
    connect() {}
    disconnect() {}
  });
  vi.stubGlobal("AudioContext", class {
    sampleRate = sampleRate;
    state = "running";
    destination = {};
    audioWorklet = {
      addModule: async () => {
        if (!useWorklet) throw new Error("worklet unavailable");
      },
    };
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
    feedMs: (durationMs: number, amplitude: number, blockSamples = Math.round((sampleRate * 20) / 1000)) => {
      const totalSamples = Math.round((sampleRate * durationMs) / 1000);
      for (let offset = 0; offset < totalSamples; offset += blockSamples) {
        const len = Math.min(blockSamples, totalSamples - offset);
        const chunk = new Float32Array(len).fill(amplitude);
        if (useWorklet) {
          workletNodes.at(-1)?.port.onmessage?.({ data: chunk } as MessageEvent<Float32Array>);
        } else {
          processors.at(-1)?.onaudioprocess?.({
            inputBuffer: { getChannelData: () => chunk },
          });
        }
      }
    },
  };
}

describe("renderer recorder live segmentation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("emits live segments at pauses and sends the full recording clip plus liveSegmentCount and null liveTailClip on stop", async () => {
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

    // Stop immediately with no second sentence -> still sends full clip + liveSegmentCount + null tail.
    recorder.stop("live-1");
    await vi.waitFor(() => expect(recorder.recorderApi.submitAudioClip).toHaveBeenCalledTimes(1), { timeout: 2_000 });
    expect(recorder.recorderApi.reportRecorderFailure).not.toHaveBeenCalled();
    const submission = recorder.recorderApi.submitAudioClip.mock.calls[0]?.[0];
    expect(submission?.clip.pcmData.length).toBeGreaterThan(30_000);
    expect(submission?.liveSegmentCount).toBe(1);
    expect(submission?.liveTailClip).toBeNull();
  });

  it("attaches liveTailClip when trailing speech remains uncommitted on stop", async () => {
    const recorder = await loadLiveRecorder(true);
    recorder.start("live-tail");
    await vi.waitFor(() => {
      recorder.feedMs(20, 0.08);
      expect(recorder.recorderApi.reportRecorderStarted).toHaveBeenCalledWith("live-tail");
    });

    recorder.feedMs(1_400, 0.08);
    recorder.feedMs(700, 0);
    await vi.waitFor(() => expect(recorder.recorderApi.submitLiveSegment).toHaveBeenCalledTimes(1));

    // Speak another 800ms without pausing and stop.
    recorder.feedMs(800, 0.09);
    recorder.stop("live-tail");
    await vi.waitFor(() => expect(recorder.recorderApi.submitAudioClip).toHaveBeenCalledTimes(1), { timeout: 2_000 });

    const submission = recorder.recorderApi.submitAudioClip.mock.calls[0]?.[0];
    expect(submission?.clip.durationSeconds).toBeGreaterThan(2.5);
    expect(submission?.liveSegmentCount).toBe(1);
    expect(submission?.liveTailClip).not.toBeNull();
    expect(submission?.liveTailClip?.durationSeconds).toBeCloseTo(0.8, 1);
  });

  it("buffers 128-sample 48kHz AudioWorklet blocks into exact 20ms chunks before resampling to 16kHz", async () => {
    const recorder = await loadLiveRecorder(true, 48_000, true);
    recorder.start("worklet-48k");
    await vi.waitFor(() => {
      recorder.feedMs(20, 0.08, 128);
      expect(recorder.recorderApi.reportRecorderStarted).toHaveBeenCalledWith("worklet-48k");
    });

    recorder.feedMs(1_400, 0.08, 128);
    recorder.feedMs(700, 0, 128);
    await vi.waitFor(() => expect(recorder.recorderApi.submitLiveSegment).toHaveBeenCalledTimes(1));

    const segClip = recorder.recorderApi.submitLiveSegment.mock.calls[0]?.[0].clip;
    expect(segClip?.sampleRate).toBe(16_000);
    // Exact 320-sample 16kHz frames (no 2.7ms micro-frame resampling drift).
    expect((segClip?.pcmData.length ?? 0) % 320).toBe(0);

    recorder.stop("worklet-48k");
    await vi.waitFor(() => expect(recorder.recorderApi.submitAudioClip).toHaveBeenCalledTimes(1), { timeout: 2_000 });
    const submission = recorder.recorderApi.submitAudioClip.mock.calls[0]?.[0];
    expect(submission?.liveSegmentCount).toBe(1);
    expect(submission?.clip.sampleRate).toBe(16_000);
    expect(submission?.clip.durationSeconds).toBeGreaterThan(2.0);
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
