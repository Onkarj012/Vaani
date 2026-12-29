# A lowercase word after an abbreviation stays lowercase

- rejected: always starting a new sentence after the dot; guessing from the next word whether a sentence ended
- why: "5 p.m. on Friday" became "5 p.m. On Friday". Speech services that write dots also write capitals, so a lowercase word there almost always continues the sentence. The cost is that an all-lowercase "at 5 p.m. he left" no longer gets its capital.
- source: T3 thread that audited CI and planned the agent workflow
- status: active
