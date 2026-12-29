# The app UI (#60) and overlay (#57) are built and tested together; Vaani Dev is not built from `feat/app-ui-v2` alone

- rejected: rebuilding Vaani Dev from PR #60 / `feat/app-ui-v2` alone, which dropped the overlay redesign
- why: Onkar: changing the app UI had "reverted the overlay UI that we just changed"; the other open UI PRs should be included and merged first
- source: T3 thread "Ship the v2-11 app UI to Vaani"
- status: active
