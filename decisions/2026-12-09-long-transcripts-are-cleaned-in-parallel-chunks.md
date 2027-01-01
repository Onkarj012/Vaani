# Long transcripts are formatted as up to 4 sentence chunks in parallel; enumerations are never split

- rejected: single-request sequential formatting for 60+ word transcripts or arbitrary mid-sentence/list splitting
- why: formatting up to 4 sentence-aligned chunks concurrently cuts long-transcript cleanup latency below the 1500 ms Groq live deadline while keeping numbered/bulleted lists intact
- source: T3 thread "Vaani speed, cleanup and accuracy"
- status: active
