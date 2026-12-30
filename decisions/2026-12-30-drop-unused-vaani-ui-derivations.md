# The main-window UI context drops unused derived history and dictionary views, and Home formats only its four recent rows

- rejected: keeping empty placeholder arrays in `VaaniUiContext`, or continuing to format all history rows and scan a full-history haystack for dictionary usage on every load, dictation, and dictionary toggle
- why: nothing outside `src/renderer/context/vaani-ui.tsx` read `wordHistory`, `weeklyActivity`, `userDictionary`, `stats`, or `historyHaystack`; Settings only needed the dictionary entry count; Home only renders four recent rows. Computing only what the UI reads removes hundreds of milliseconds of wasted main-thread work
- source: T3 thread "10x Win Hunt (eb346771-064d-4c2d-8eee-93ad91eeb6ab)"
- status: active
