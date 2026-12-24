# Vaani decisions

Log of project decisions, newest first. Agents add entries as decisions happen; Ledger dedupes and marks superseded entries.

Entry format:

## YYYY-MM-DD — decision in one line
- rejected: ...
- why: ... (or "not stated")
- source: T3 thread "<title>"
- status: active | superseded by <date — decision>

---

## 2026-12-25 — Skip a provider that timed out in a live dictation for two minutes, tried last but never removed
- rejected: a permanent switch to the fallback, a user setting for the window, persisting cooldowns across restarts, and clearing cooldowns on provider, model or API key change (no existing hook; the 2-minute window expires on its own)
- why: while the primary stalled, every dictation paid the full STT timeout (about 6.4 s for a 2 s clip, about 18 s for a 60 s clip) before the fallback ran. The cooldown is in memory only. It starts only on a live timeout with failover on and a fallback left, and a success clears it.
- source: T3 thread "mcp:launch:9dbcd442a6bf2a6cdbd924cf9129d9f8a62b6f9aeeaa47014bc334b3b1a9b293"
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
