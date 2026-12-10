import { contextBridge, ipcRenderer } from "electron";
import { IpcChannel } from "@shared/ipc";
import type { AudioVisualFrame, RecorderCommand, RecorderConfig, RecorderFailure, RecorderLiveSegmentSubmission, RecorderSubmission, RecorderSuspensionAck } from "@shared/types";

function subscribe<T>(channel: IpcChannel, cb: (payload: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("__VAANI_RECORDER__", {
  onStartRecording: (cb: (payload: RecorderCommand) => void) => subscribe<RecorderCommand>(IpcChannel.StartRecording, cb),
  onStopRecording: (cb: (payload: RecorderCommand) => void) => subscribe<RecorderCommand>(IpcChannel.StopRecording, cb),
  onAbortRecording: (cb: (payload: RecorderCommand) => void) => subscribe<RecorderCommand>(IpcChannel.AbortRecording, cb),
  onSuspendRecording: (cb: (payload: RecorderCommand) => void) => subscribe<RecorderCommand>(IpcChannel.SuspendRecording, cb),
  onResumeRecording: (cb: (payload: RecorderCommand) => void) => subscribe<RecorderCommand>(IpcChannel.ResumeRecording, cb),
  onPauseCapture: (cb: (payload: RecorderCommand) => void) => subscribe<RecorderCommand>(IpcChannel.PauseCapture, cb),
  onResumeCapture: (cb: (payload: RecorderCommand) => void) => subscribe<RecorderCommand>(IpcChannel.ResumeCapture, cb),
  submitAudioClip: (payload: RecorderSubmission) => ipcRenderer.invoke(IpcChannel.SubmitAudioClip, payload),
  submitLiveSegment: (payload: RecorderLiveSegmentSubmission) => ipcRenderer.invoke(IpcChannel.RECORDER_LIVE_SEGMENT, payload),
  reportRecorderReady: () => ipcRenderer.invoke(IpcChannel.RecorderReady),
  reportRecorderStarted: (sessionId: string) => ipcRenderer.invoke(IpcChannel.RecorderStarted, sessionId),
  reportAudioFrame: (frame: AudioVisualFrame) => ipcRenderer.invoke(IpcChannel.ReportAudioFrame, frame),
  reportRecorderFailure: (payload: RecorderFailure) => ipcRenderer.invoke(IpcChannel.RecorderFailure, payload),
  reportRecorderSuspended: (payload: RecorderSuspensionAck) => ipcRenderer.invoke(IpcChannel.RecorderSuspended, payload),
  prepareRecordingInput: () => ipcRenderer.invoke(IpcChannel.PrepareRecordingInput),
  restoreRecordingInput: (deviceId: number | null) => ipcRenderer.invoke(IpcChannel.RestoreRecordingInput, deviceId),
  getRecorderConfig: () => ipcRenderer.invoke(IpcChannel.GetRecorderConfig),
  listAudioInputDevices: () => ipcRenderer.invoke(IpcChannel.ListAudioInputDevices),
  requestMicrophonePermission: () => ipcRenderer.invoke(IpcChannel.RequestMicrophonePermission),
  onRecorderConfigChanged: (cb: (payload: RecorderConfig) => void) => subscribe<RecorderConfig>(IpcChannel.RecorderConfigChanged, cb)
});
