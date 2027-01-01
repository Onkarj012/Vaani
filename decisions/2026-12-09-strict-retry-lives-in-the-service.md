# Strict retry moved from the Groq adapter into the service for all providers, within the live deadline

- rejected: keeping strict retry inside individual provider adapters (causing nested retries or inconsistent provider behavior) or retrying unconditionally past the live timeout
- why: centralizing one deadline-aware strict retry in `TranscriptionService.formatTranscriptBlock` ensures every cleanup provider gets meaning-guard recovery without exceeding the live formatting budget or triggering 4 nested calls
- source: T3 thread "Vaani speed, cleanup and accuracy"
- status: active
