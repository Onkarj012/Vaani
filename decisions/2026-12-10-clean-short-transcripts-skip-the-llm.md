# Short transcripts (4–8 words) already capitalized and punctuated with no fillers, repeats, Title Case, or cues skip the LLM formatter

- rejected: sending every 4–8 word transcript to the remote LLM formatter, or skipping unformatted lowercase/unpunctuated STT output
- why: avoids a 150–400 ms remote cleanup round-trip on clean STT output while still letting the LLM fix missing capitalization, terminal punctuation, apostrophe-less contractions, standalone lowercase `i`, Title Case, fillers, repeats, and spoken cues
- source: T3 thread "Vaani speed, cleanup and accuracy"
- status: active
