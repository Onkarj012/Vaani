# Dictation keeps Groq Whisper large-v3-turbo + Claude Haiku 5.5; quality work fixes deterministic cleanup and matches the benchmark to production before any Haiku prompt tuning

- rejected: tuning the Haiku prompt first
- why: saved results support the pair (30/75 exact without Haiku, 35/75 with it on Turbo transcripts); the Sol review found transcription errors and cleanup damage, not the formatter, cause most misses
- source: T3 thread "Vaani Handoff Notes"
- status: active
