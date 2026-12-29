# Skip a provider that timed out in a live dictation for two minutes, tried last but never removed

- rejected: a permanent switch to the fallback, a user setting for the window, persisting cooldowns across restarts, and clearing cooldowns on provider, model or API key change (no existing hook; the 2-minute window expires on its own)
- why: while the primary stalled, every dictation paid the full STT timeout (about 6.4 s for a 2 s clip, about 18 s for a 60 s clip) before the fallback ran. The cooldown is in memory only. It starts only on a live timeout with failover on and a fallback left, and a success clears it.
- source: T3 thread "mcp:launch:9dbcd442a6bf2a6cdbd924cf9129d9f8a62b6f9aeeaa47014bc334b3b1a9b293"
- status: active
