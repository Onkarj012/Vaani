# Vaani decisions

Log of project decisions, newest first. Agents add entries as decisions happen; Ledger dedupes and marks superseded entries.

Entry format:

## YYYY-MM-DD — decision in one line
- rejected: ...
- why: ... (or "not stated")
- source: T3 thread "<title>"
- status: active | superseded by <date — decision>

---

## 2026-12-10 — Style presets change layout and punctuation only, never words, because the content guard rejects rewording
- rejected: letting style presets paraphrase, expand, or rewrite dictated words
- why: `judgeFormatterReply` enforces word-for-word fidelity, so keeping style rules strictly to layout and punctuation avoids false guard rejections
- source: T3 thread "Vaani speed, cleanup and accuracy"
- status: active

## 2026-12-10 — Context awareness (default off) sends at most 12 identifier-like terms from the focused field as STT hints and drives app-aware style selection; no window title
- rejected: sending raw focused-field prose, window titles, emails, URLs, or secrets to STT/LLM providers, or enabling context awareness by default
- why: extracting up to 12 filtered identifier, filename, and proper-noun terms from the last 2,000 characters and gating behind an opt-in setting improves accuracy while preserving privacy
- source: T3 thread "Vaani speed, cleanup and accuracy"
- status: active

## 2026-12-10 — Short transcripts (4–8 words) already capitalized and punctuated with no fillers, repeats, Title Case, or cues skip the LLM formatter
- rejected: sending every 4–8 word transcript to the remote LLM formatter, or skipping unformatted lowercase/unpunctuated STT output
- why: avoids a 150–400 ms remote cleanup round-trip on clean STT output while still letting the LLM fix missing capitalization, terminal punctuation, apostrophe-less contractions, standalone lowercase `i`, Title Case, fillers, repeats, and spoken cues
- source: T3 thread "Vaani speed, cleanup and accuracy"
- status: active

## 2026-12-09 — Strict retry moved from the Groq adapter into the service for all providers, within the live deadline
- rejected: keeping strict retry inside individual provider adapters (causing nested retries or inconsistent provider behavior) or retrying unconditionally past the live timeout
- why: centralizing one deadline-aware strict retry in `TranscriptionService.formatTranscriptBlock` ensures every cleanup provider gets meaning-guard recovery without exceeding the live formatting budget or triggering 4 nested calls
- source: T3 thread "Vaani speed, cleanup and accuracy"
- status: active

## 2026-12-09 — Long transcripts are formatted as up to 4 sentence chunks in parallel; enumerations are never split
- rejected: single-request sequential formatting for 60+ word transcripts or arbitrary mid-sentence/list splitting
- why: formatting up to 4 sentence-aligned chunks concurrently cuts long-transcript cleanup latency below the 1500 ms Groq live deadline while keeping numbered/bulleted lists intact
- source: T3 thread "Vaani speed, cleanup and accuracy"
- status: active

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
