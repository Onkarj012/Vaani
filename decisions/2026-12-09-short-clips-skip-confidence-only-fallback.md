# Live STT no longer falls back to the second provider for clips of 2 s or less with 4 words or fewer that failed only on confidence; errors still fall back

- rejected: Keeping unconditional low-confidence fallback for short clips, or disabling low-confidence fallback for all clips.
- why: 19 of 200 live traces hit low-confidence fallback on short clips; 18 of 19 failed on the fallback (15 "No speech detected", 3 402), adding 1.5-3.1 s of wasted wait while keeping full-length fallback for long low-confidence clips.
- source: T3 thread "Vaani speed, cleanup and accuracy"
- status: active
