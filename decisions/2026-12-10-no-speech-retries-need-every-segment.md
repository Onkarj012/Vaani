# No-speech retries require all segments to read 0.6 or more when per-segment scores exist, and skip clearly voiced transcripts of 5 or more words with avgLogprob above -1.0

- rejected: Relying on the max segment `no_speech_prob` alone, or disabling `provider-no-speech-probability` retries globally.
- why: Real voiced multi-segment recordings with a silent tail (e.g. `[0, 0, 0, 0, 0, 0.93]`) and clearly voiced full sentences with noisy single-segment `no_speech_prob` (`0.76–0.85`) triggered false fallbacks, while short/quiet/low-logprob clips and silence hallucinations still need retries.
- source: T3 thread "10adde37-4cb2-4f21-9360-cf82381ee440"
- status: active
