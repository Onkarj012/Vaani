# CI restarts a Mac build only when GitHub never gave it a machine, up to 3 times

- rejected: retrying every failed build; dropping the Mac build from PRs; merging without it each time
- why: 15 of the 21 Mac jobs from 24 to 28 December never started, so good PRs looked broken. A real build failure must stay red. This has to work before `main` can require the build.
- source: T3 thread that audited CI and planned the agent workflow
- status: active
