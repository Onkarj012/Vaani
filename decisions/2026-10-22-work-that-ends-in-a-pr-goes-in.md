# Work that ends in a PR goes in its own worktree off `main`; one-line fixes go straight in the root checkout, which stays on `main`

- rejected: not stated
- why: Onkar: "we work in worktrees, keep the local dir here on main"; agents didn't know the rule, and the Dock rule relies on it
- source: T3 thread "Analyze Repository Agent Instructions"
- status: active
