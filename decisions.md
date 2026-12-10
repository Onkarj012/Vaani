# Vaani decisions

Log of project decisions, newest first. Agents add entries as decisions happen; Ledger dedupes and marks superseded entries.

Entry format:

## YYYY-MM-DD — decision in one line
- rejected: ...
- why: ... (or "not stated")
- source: T3 thread "<title>"
- status: active | superseded by <date — decision>

---

## 2026-12-10 — No-speech retries require all segments to read ≥0.6 when per-segment scores exist, and skip clearly voiced 5+ word transcripts with avgLogprob > -1.0.
- rejected: Relying on the max segment `no_speech_prob` alone, or disabling `provider-no-speech-probability` retries globally.
- why: Real voiced multi-segment recordings with a silent tail (e.g. `[0, 0, 0, 0, 0, 0.93]`) and clearly voiced full sentences with noisy single-segment `no_speech_prob` (`0.76–0.85`) triggered false fallbacks, while short/quiet/low-logprob clips and silence hallucinations still need retries.
- source: T3 thread "10adde37-4cb2-4f21-9360-cf82381ee440"
- status: active

---

## 2026-12-09 — Live STT no longer falls back to the second provider for ≤2 s clips with ≤4 words that failed only on confidence; errors still fall back.
- rejected: Keeping unconditional low-confidence fallback for short clips, or disabling low-confidence fallback for all clips.
- why: 19 of 200 live traces hit low-confidence fallback on short clips; 18 of 19 failed on the fallback (15 "No speech detected", 3 402), adding 1.5-3.1 s of wasted wait while keeping full-length fallback for long low-confidence clips.
- source: T3 thread "Vaani speed, cleanup and accuracy"
- status: active

---

## 2026-10-24 — Track cleanup regressions with an offline comparison of saved baseline and candidate reports
- rejected: a new evaluation framework, scheduled paid runs, automatic baseline replacement, and folding production cleanup fixes into this PR
- why: the user wants regressions measured during ongoing quality work without turning every change into a long testing campaign. Reuse #43's JSON, compare each clip, and keep model calls separate. Require a declared experiment for recorded configuration/model differences; label legacy configuration gaps instead of claiming verified comparability. Metric changes do not establish meaning preservation.
- source: T3 thread "ec4341f0-203a-4e39-ba47-1945bd812c01"
- status: active

## 2026-10-22 — AGENTS.md is the single agent instruction file; CLAUDE.md imports it with `@AGENTS.md`
- rejected: CLAUDE.md as a symlink; keeping two copies; a minimal merge that kept the old structure; keeping the Context Rules section
- why: the two files had drifted (`bun test` vs `bun run test`, Dock rule and decisions log only in AGENTS.md). An import line leaves room for Claude-only lines. Context Rules repeated default agent behavior, and its "delegate 3+ files" line overrode the global "work alone" default.
- source: T3 thread "AGENTS.md / CLAUDE.md merge"
- status: active
