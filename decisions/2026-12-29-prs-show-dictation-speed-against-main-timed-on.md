# PRs show dictation speed against `main`, timed on one Linux machine with fake speech and cleanup services, and it never blocks a merge

- rejected: a fixed time limit; comparing with a number saved from an earlier run; real providers; a required check
- why: GitHub machines differ in speed, so only two versions timed in the same job can be compared. Real providers vary more than Vaani does and need API keys. It can block merges once we know how much the number moves by itself.
- source: T3 thread that audited CI and planned the agent workflow
- status: active
