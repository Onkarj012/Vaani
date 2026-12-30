# History page windows rows with fixed collapsed height and lazy visible proof summaries

- rejected: fixing only proof summaries and time formatting without windowing; progressive batching (PR #78)
- why: at 2,000 rows and 500 dictionary words, keeping all 2,000 rows (~50,000 DOM nodes) in the page still costs ~134 ms of layout and style recalculation plus DOM mount work on open (~3.4x instead of the 10x target). Progressive batching caused ~700 ms jump-to-end stalls and 100-146 ms scroll hitches. Fixed-height windowing with synchronous scroll flushing keeps DOM size around 20-35 rows, computes proof summaries only for rendered rows, and keeps jump-to-end instant with zero blank scroll frames.
- source: T3 thread "10x Win Hunt: History page"
- status: active
