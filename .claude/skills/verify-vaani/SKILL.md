---
name: verify-vaani
description: Prove a Vaani change in the real macOS app. Drives a separate "Vaani Test" copy, dictates a recorded clip into TextEdit, checks the result and saves screenshots. Use after changing dictation, insertion, cleanup, the overlay, History or any app page.
---

# Verify Vaani

Run from the repo root, on the branch you changed.

1. Build: `scripts/test-app.sh build` (about 40 s). Build again after every source change.
2. Check the setup: `bun .claude/skills/verify-vaani/scripts/verify.ts doctor`
3. Drive the feature you changed:
   - `bun .claude/skills/verify-vaani/scripts/verify.ts dictation`
   - `bun .claude/skills/verify-vaani/scripts/verify.ts page History` (or Dashboard, Snippets, Dictionary, Insights)
4. Open the screenshots in the printed proof folder. Put the output and the screenshots that show your change in the PR.

Each run starts Vaani Test with empty data and quits it at the end. Proof stays in `out/verify/<time>/`, which Git ignores.

## Rules

- Every command opens Vaani Test on the user's screen, and `dictation` also brings TextEdit to the front for about 20 seconds. Before each run, say what will open and for how long, then wait for the user's OK. Run it once, when the change is ready, not after every edit.
- It uses the user's saved API keys, so each run costs one real speech request and one cleanup request.
- Only one run at a time. Never drive or stop `Vaani` or `Vaani Dev`; they are the user's.
- If `doctor` reports a missing permission, ask the user to grant it. Do not work around it.
- Say what you did not check. A pass covers only the lines it prints.

[features/README.md](features/README.md) lists what each feature needs as proof. Update it when a user path changes.
