import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GroqSttProvider, warmGroqConnection } from "@main/providers/groq/groqStt";
import { openRouterPostJson, warmOpenRouterConnection } from "@main/providers/openrouter/client";

// A real local server, because only real sockets show whether the warm-up connection gets reused.
type WarmReply = "answer" | "hang" | "drop";

interface LocalServer {
  sockets: number;
  warmUps: Array<{ method: string; authorization: string | undefined }>;
  warmUpsFinished: number;
  postSockets: number[];
  close(): Promise<void>;
}

const realFetch = globalThis.fetch;

async function startServer(warmReply: WarmReply): Promise<LocalServer> {
  const socketIds = new WeakMap<object, number>();
  const state: LocalServer = { sockets: 0, warmUps: [], warmUpsFinished: 0, postSockets: [], close: async () => undefined };
  const server = http.createServer((req, res) => {
    const socketId = socketIds.get(req.socket) ?? 0;
    if (req.method !== "POST") {
      state.warmUps.push({ method: req.method ?? "", authorization: req.headers.authorization });
      if (warmReply === "hang") return;
      if (warmReply === "drop") { req.socket.destroy(); return; }
      res.on("finish", () => { state.warmUpsFinished += 1; });
      // Too big to sit in fetch's buffers, so the socket is free for reuse only if the warm-up reads the whole body.
      const body = JSON.stringify({ error: { message: "x".repeat(4_000_000) } });
      res.writeHead(403, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
    state.postSockets.push(socketId);
    req.resume();
    req.on("end", () => {
      const body = JSON.stringify({ text: "hello there", segments: [], choices: [{ message: { content: "ok" } }] });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
    });
  });
  server.on("connection", (socket) => {
    state.sockets += 1;
    socketIds.set(socket, state.sockets);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
      .replace("https://api.groq.com", origin)
      .replace("https://openrouter.ai", origin);
    return realFetch(url, init);
  });
  state.close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return state;
}

const clip = { pcmData: new Float32Array(1_600).fill(0.1), sampleRate: 16_000, durationSeconds: 0.1, rmsFrames: [0.1] };

const providers = {
  groq: {
    warm: warmGroqConnection,
    post: () => GroqSttProvider.transcribe(clip, { apiKey: "test-key", language: "en" }),
  },
  openrouter: {
    warm: warmOpenRouterConnection,
    post: () => openRouterPostJson({ path: "/chat/completions", apiKey: "test-key", body: "{}", headers: { "Content-Type": "application/json" } }),
  },
};

let server: LocalServer | undefined;

afterEach(async () => {
  vi.unstubAllGlobals();
  await server?.close();
  server = undefined;
});

describe.each(Object.entries(providers))("%s warm-up", (_name, provider) => {
  it("leaves an open socket that the next POST reuses", async () => {
    server = await startServer("answer");
    await provider.warm();
    await vi.waitFor(() => expect(server?.warmUpsFinished).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 50));

    await provider.post();

    // OPTIONS, because a GET would download OpenRouter's whole model list on every dictation.
    expect(server.warmUps).toEqual([{ method: "OPTIONS", authorization: undefined }]);
    expect(server.sockets).toBe(1);
    expect(server.postSockets).toEqual([1]);
  });

  it.each(["hang", "drop"] as const)("does not hold up or break the POST when the warm-up gets %s", async (reply) => {
    server = await startServer(reply);
    void provider.warm();
    await vi.waitFor(() => expect(server?.warmUps).toHaveLength(1));

    const startedAt = performance.now();
    await expect(provider.post()).resolves.toBeDefined();
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });
});
