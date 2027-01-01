# Agents test in "Vaani Test", a separate app with its own data folder, bundle ID and hotkey, that reads the saved API keys but cannot change them

- rejected: running `bun run dev` against `~/.vaani`; patching the packaged app the way the Vaani Dev build script does; a separate test API key
- why: agents need to prove changes in the real app without touching Onkar's data or running copy. The folder is fixed at build time, so reopening the app cannot point it at real data. Onkar chose to use the same key.
- source: T3 thread that audited CI and planned the agent workflow
- status: active
