# The Groq and OpenRouter warm-up requests use OPTIONS and read the reply body, so the real POST reuses their socket

- rejected: HEAD, because fetch closes the socket after a HEAD reply and the POST opens a new one. GET /models, because OpenRouter's model list is a large download on every dictation. A second warm-up on key press, because in a local bench (2 s clip, 600 ms round trips) it saved nothing: the release warm-up borrows the warm socket and the POST still opens a new one. A second warm-up before cleanup, because speech-to-text over 4 s is rare in recorded traces. Electron's fetch drops an idle socket after about 4 s, so cleanup after a slower speech-to-text opens a new one, as before. Warming Groq for `groq-llm` cleanup, because groq-sdk uses node-fetch with its own connection pool, so a fetch warm-up cannot reach it.
- why: measured on the real hosts, OPTIONS with the body read cut connection time from about 220 ms to about 80 ms per stage. Groq answers a keyless OPTIONS with a small 403, OpenRouter with an empty 204.
- source: T3 thread "10x Win Hunt: reuse the early connections"
- status: active
