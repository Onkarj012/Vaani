import type { AudioClip } from "@shared/types";
import { createCancellationScope, RequestTimeoutError } from "@main/cancellation";

export const STT_TIMEOUT_MS = 20_000;

// Quantizes one float sample to the 16-bit PCM value the WAV encoder writes.
export function toPcm16(sample: number): number {
  return Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
}

export function createWavBuffer(audio: AudioClip): Buffer {
  const dataSize = audio.pcmData.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(audio.sampleRate, 24);
  buf.writeUInt32LE(audio.sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < audio.pcmData.length; i++) {
    buf.writeInt16LE(toPcm16(audio.pcmData[i] ?? 0), 44 + i * 2);
  }
  return buf;
}

export function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs = STT_TIMEOUT_MS,
): Promise<Response> {
  const scope = createCancellationScope(init.signal ?? undefined, Date.now() + timeoutMs);
  return (async () => {
    try {
      const response = await fetch(input, { ...init, signal: scope.signal });
      // Reading the body inside the scope keeps a stalled reply under the same deadline.
      const body = await response.arrayBuffer();
      if (scope.signal.aborted && !init.signal?.aborted) throw new RequestTimeoutError();
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    } catch (error) {
      if (scope.signal.aborted && !init.signal?.aborted) throw new RequestTimeoutError();
      throw error;
    } finally {
      scope.dispose();
    }
  })();
}
