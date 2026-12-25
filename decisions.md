# Vaani decisions

Log of project decisions, newest first. Agents add entries as decisions happen; Ledger dedupes and marks superseded entries.

Entry format:

## YYYY-MM-DD — decision in one line
- rejected: ...
- why: ... (or "not stated")
- source: T3 thread "<title>"
- status: active | superseded by <date — decision>

---

## 2026-12-25 — History doubles its rendered row count on each scroll step, starting at 100, with no cap and no memoization
- rejected: adding 100 rows per step (a 2,000-row jump then took about 2.3 s, because each step re-rendered every mounted row); capping each step at 400 rows (the worst frame stayed about the same, and the jump got slower); memoizing rows or moving the batch state into the row list (the user asked for no row restructure); fixed-height virtualization (rows expand and edit in place, so heights vary)
- why: doubling reaches 2,000 rows in 5 steps instead of 19 and cuts the jump to end from about 2.3 s to about 0.75 s at 1x. The worst frame during a wheel-speed scroll is still about 190 ms at 1x, so the hitch remains open. Rows being edited or expanded stay mounted.
- source: T3 thread "mcp:launch:9dbcd442a6bf2a6cdbd924cf9129d9f8a62b6f9aeeaa47014bc334b3b1a9b293"
- status: active

## 2026-12-25 — History renders rows in batches of 100 as the user scrolls, not a virtualized list
- rejected: fixed-height virtualization (rows expand and edit in place, so heights vary); a new list library; rendering every match with memoized rows
- why: a 2,000-row history made each search keystroke take about 150 ms, and the rows can grow when expanded. Batches cut the cost before the list reaches the user. Rows being edited or expanded stay mounted.
- source: T3 thread "mcp:launch:9dbcd442a6bf2a6cdbd924cf9129d9f8a62b6f9aeeaa47014bc334b3b1a9b293"
- status: superseded by 2026-12-25 — History doubles its rendered row count on each scroll step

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
