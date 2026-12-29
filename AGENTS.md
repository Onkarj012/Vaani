# Vaani

macOS voice dictation app. Electron Forge + Vite + React + TypeScript, native macOS addon, multi-provider transcription (Groq, OpenAI, Deepgram, local whisper.cpp) and LLM formatting.

## Commands
Scripts live in `package.json`; run them with `bun run <script>`.
- Tests: `bun run test` (Vitest). Plain `bun test` starts Bun's own runner and reports ~49 bogus failures.
- `dev`, `build`, `make`, `publish` all build `vaani_native.node` first. Keep that native build step in every script; the app fails to load without it.
- Run the real app with `scripts/test-app.sh build`, `start` and `stop`. It opens "Vaani Test", which has its own data, hotkey (`Ctrl+Option+Shift+F9`) and read-only access to the saved API keys. `dev` uses the real data in `~/.vaani`.

## Worktrees
- Work that ends in a PR goes in its own git worktree off `main`. One-line fixes can go straight in the root checkout.
- The root checkout stays on `main`.

## Layout
- `src/main/` holds business logic as main-process services. `src/renderer/` is presentation only; reusable renderer logic goes in hooks.
- `src/preload/` is the IPC bridge; `src/shared/` holds types, defaults, and IPC channel names.
- Reuse UI primitives in `src/renderer/components/ui/`.

## Code style
- TypeScript strict. `import type` for type-only imports. Real types instead of `any`.
- Import across folders with path aliases (`@main/*`, `@renderer/*`, `@shared/*`, `@preload/*`).
- Tailwind utility classes.

## Area rules
Read before editing:
- `src/main/**` → `.claude/rules/main-process.md` (dictation lifecycle, services).
- `src/shared/ipc.ts`, `src/preload/**`, renderer IPC calls → `.claude/rules/ipc-compat.md`.
- Dock or window-activation bugs → diff the current branch against `main` before touching window lifecycle code. Create windows on demand; add startup prewarm or hidden windows only when required and verified to leave Dock visibility unchanged.

## Testing
- Change a user can see or feel → run the `verify-vaani` skill and put its proof in the PR.
- Logic change in `src/main/` or `src/shared/` → add or adjust a test in `tests/unit/`, then `bun run test`.
- Cleanup changed text it should have left alone → add the sentence to `tests/fixtures/keep-unchanged.json` with the fix.
- Type-heavy refactor → `bun run typecheck`.
- Speed change → `bun scripts/compare-speed.ts <checkout of main>` times release to text against `main`. PRs get the same report as a comment.

## PR labels
Add these when you open a PR, and keep the first two current. Use no others.
- `needs-decision`: stuck until Onkar chooses something. Put the question in the PR. Remove it once answered.
- `needs-mac-check`: changes dictation, typing or the overlay, and `verify-vaani` has not passed on the latest commit. Remove it when it passes.
- `parked`: on hold. Only Onkar adds or removes it. Leave these PRs alone.
- `ui`: changes what the user sees. Put before and after screenshots in the PR.
- `performance`: meant to change speed or memory. Put before and after numbers in the PR.

## Guardrails
- Ask before adding a dependency.
- Keep API keys out of source, docs, and commits.
- Edit source only; `.vite/`, `build/`, `out/`, `dist/`, `coverage/` are generated.

## Graphify
- Architecture questions → read `graphify-out/GRAPH_REPORT.md` first for hubs and clusters; `graphify-out/graph.json` has the call graph.
- After changing code files, run `graphify update .` (AST only, no API cost).

## Decisions log
When a choice between options changes what gets built or how (stack, architecture, scope cuts, naming, data model, a dropped approach), add a file to `decisions/`, named `YYYY-MM-DD-short-name.md` with the date in IST. `decisions/README.md` has the format: the decision in one line, what was rejected, why ("not stated" if no reason was given), the source thread, and a status. If it reverses an older one, mark that file superseded instead of deleting it. Do not add entries to `decisions.md`.

Product behavior, permissions, and release steps: `README.md`.
