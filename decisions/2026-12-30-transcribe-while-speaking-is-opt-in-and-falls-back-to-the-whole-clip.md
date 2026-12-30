# Transcribe while speaking is opt-in, does speech-to-text only, and falls back to the whole recording on any doubt

- rejected: cleaning up each segment ahead of time (corrections like "scratch that" can cross a cut); fixed-length cuts or PR #74's 12 to 15 s hard splits (they can cut inside a word); cutting at pauses shorter than 0.5 s (`say` speech has 0.2 to 0.35 s gaps between sentences, too close to gaps inside speech); waiting on a slow segment without a limit; racing a second whole-recording request against slow segments (doubles uploads on the slow links that need the feature)
- why: losing or changing a user's words is worse than being slow. Segments are 20 to 28 s and cut only in the middle of a pause of at least 0.5 s. With no such pause the recording goes whole, as today. Any failed, unreliable, cancelled, mismatched or mixed-language segment, or a wait past the expected time for the whole recording, also sends the whole recording. A tail counts as having no words only when the reply was empty or no-speech and the recorder found the whole tail below its pause level.
- source: 10x Win Hunt build task (T3 thread eb346771), brief in AHEAD.md
- status: active
