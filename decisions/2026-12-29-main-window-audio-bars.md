# The main window does not keep unused audio bars in shared state

- rejected: keeping the bars in AppRoot state and shared context, or removing the preload API and IPC channel
- why: no main-window page reads the bars, and each audio frame rerendered pages that consume the shared context
- source: T3 thread "mcp:launch:9dbcd442a6bf2a6cdbd924cf9129d9f8a62b6f9aeeaa47014bc334b3b1a9b293"
- status: active
