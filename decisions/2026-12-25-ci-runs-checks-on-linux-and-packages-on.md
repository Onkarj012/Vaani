# CI runs checks on Linux and packages on macOS, in parallel

- rejected: one sequential macOS job; two macOS jobs; caching Bun packages
- why: tests were about 20 s of a 150 s run, so removing tests could not fix wall time. The native addon was compiled twice, and checks waited for nothing the build needed. A second macOS job would add queueing, and unassigned macOS runners already caused failed runs. The native addon test runs in the macOS job because Linux cannot build the addon.
- source: T3 thread "Test suite pruning"
- status: active
