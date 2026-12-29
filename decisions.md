# Vaani decisions

Log of project decisions, newest first. Agents add entries as decisions happen; Ledger dedupes and marks superseded entries.

Entry format:

## YYYY-MM-DD — decision in one line
- rejected: ...
- why: ... (or "not stated")
- source: T3 thread "<title>"
- status: active | superseded by <date — decision>

---

## 2026-12-29 — PRs show dictation speed against `main`, timed on one Linux machine with fake speech and cleanup services, and it never blocks a merge
- rejected: a fixed time limit; comparing with a number saved from an earlier run; real providers; a required check
- why: GitHub machines differ in speed, so only two versions timed in the same job can be compared. Real providers vary more than Vaani does and need API keys. It can block merges once we know how much the number moves by itself.
- source: T3 thread that audited CI and planned the agent workflow
- status: active

## 2026-12-28 — PRs use five labels: `needs-decision`, `needs-mac-check`, `parked`, `ui`, `performance`
- rejected: labels for every change type, size and priority; no labels
- why: titles already say fix or feat, but not what a PR waits for. Onkar asked to add `ui` and `performance`, which mark PRs that need screenshots or numbers. A short list is easier for agents to keep right.
- source: T3 thread that audited CI and planned the agent workflow
- status: active

## 2026-12-28 — CI restarts a Mac build only when GitHub never gave it a machine, up to 3 times
- rejected: retrying every failed build; dropping the Mac build from PRs; merging without it each time
- why: 15 of the 21 Mac jobs from 24 to 28 December never started, so good PRs looked broken. A real build failure must stay red. This has to work before `main` can require the build.
- source: T3 thread that audited CI and planned the agent workflow
- status: active

## 2026-12-28 — Agents test in "Vaani Test", a separate app with its own data folder, bundle ID and hotkey, that reads the saved API keys but cannot change them
- rejected: running `bun run dev` against `~/.vaani`; patching the packaged app the way the Vaani Dev build script does; a separate test API key
- why: agents need to prove changes in the real app without touching Onkar's data or running copy. The folder is fixed at build time, so reopening the app cannot point it at real data. Onkar chose to use the same key.
- source: T3 thread that audited CI and planned the agent workflow
- status: active

## 2026-12-25 — CI runs checks on Linux and packages on macOS, in parallel
- rejected: one sequential macOS job; two macOS jobs; caching Bun packages
- why: tests were about 20 s of a 150 s run, so removing tests could not fix wall time. The native addon was compiled twice, and checks waited for nothing the build needed. A second macOS job would add queueing, and unassigned macOS runners already caused failed runs. The native addon test runs in the macOS job because Linux cannot build the addon.
- source: T3 thread "Test suite pruning"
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
