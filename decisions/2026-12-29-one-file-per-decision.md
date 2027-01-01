# Each decision is its own file in `decisions/`

- rejected: one shared `decisions.md`; an index file that every new decision has to edit
- why: every PR added its entry at the top of the same file, so PRs conflicted there even when their code did not. A shared index would bring the same conflicts back. `decisions.md` stays as a drop-off point because Ledger and older PRs still write to it.
- source: T3 thread that audited CI and planned the agent workflow
- status: active
