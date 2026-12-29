# Audio clips use Float32Array samples

- rejected: keeping pcmData as number[]
- why: every producer already builds float32 samples, and number[] costs more to transfer and store
- source: T3 thread "mcp:launch:9dbcd442a6bf2a6cdbd924cf9129d9f8a62b6f9aeeaa47014bc334b3b1a9b293"
- status: active
