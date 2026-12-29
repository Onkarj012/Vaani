# The overlay waveform maps loudness with a fixed dB scale (about -54 dB to -6 dB)

- rejected: adaptive per-signal or per-chunk peak normalization
- why: adaptive normalization made quiet and loud input fill the same range, so the waveform didn't follow the real input
- source: T3 thread "Review Ideas Document"
- status: active
