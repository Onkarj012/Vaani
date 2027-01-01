# The History page renders only the rows near the screen, plus the open and focused row

- rejected: rendering every row (about 50,000 nodes at 2,000 dictations, 0.7 s to open); batching rows in over several frames, as PR #78 tried (jump to end went from 2 ms to about 700 ms and scrolling hitched); fixing only the change notes and time labels (opening History still took about 300 ms at 2,000 rows, 2.4x faster, not 10x)
- why: opening History and a dictation finishing on it took 10x or more longer than with 100 rows. Spacers keep the page height and scroll position exact, so look, order, keyboard Tab order and jump to end stay the same. Rows outside the window are not in the page, so a screen reader's browse mode only reaches nearby rows until the list scrolls
- source: T3 thread "10WH (10x Win Hunt): History page"
- status: active
