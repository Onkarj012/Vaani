# History's proof view diffs the raw transcript against the typed text in the renderer, with no new data from the main process

- rejected: recording each cleanup edit in the main process at dictation time
- why: not stated; the diff needs no new storage or IPC, and dictionary fixes are matched against the user's enabled rules
- source: T3 thread "Preview Claude’s UI Pull Request"
- status: active
