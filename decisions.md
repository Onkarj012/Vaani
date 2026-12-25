# Vaani decisions

Log of project decisions, newest first. Agents add entries as decisions happen; Ledger dedupes and marks superseded entries.

Entry format:

## YYYY-MM-DD — decision in one line
- rejected: ...
- why: ... (or "not stated")
- source: T3 thread "<title>"
- status: active | superseded by <date — decision>

---

## 2026-12-25 — History renders rows in a memoized component and grows the rendered batch by doubling to 400 rows, then by 400
- rejected: adding 100 rows per step (each step re-rendered every mounted row, so a 2,000-row jump took about 2.3 s); doubling with no cap (the largest step mounted 800 rows in one frame, and the worst wheel frame was about 190 ms); fixed 100-row steps with memoized rows (the jump took 1.4 to 1.9 s); a 400-row cap without memoized rows (the worst frame stayed about 180 ms); fixed-height virtualization (rows expand and edit in place, so heights vary); a new list library
- why: a row re-renders only when its own props change, so a batch step no longer re-renders rows already on screen. Doubling to 400 keeps the jump near 0.7 s at 1x while cutting the worst wheel frame to about 100 to 150 ms. Mounting the new rows is the remaining cost, and it is open. Rows being edited or expanded stay mounted.
- source: T3 thread "mcp:launch:9dbcd442a6bf2a6cdbd924cf9129d9f8a62b6f9aeeaa47014bc334b3b1a9b293"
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
