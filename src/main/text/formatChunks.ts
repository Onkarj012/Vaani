const MIN_WORDS_TO_CHUNK = 60;
const MIN_WORDS_PER_CHUNK = 35;
const MAX_FORMAT_CHUNKS = 4;

const ENUMERATION_CUE_RE = /\b(?:first(?:ly)?|second(?:ly)?|third(?:ly)?|number\s+(?:one|two|1|2)|bullet\s+point|point\s+(?:one|1))\b/i;
// A sentence that corrects the one before it. Both must reach the formatter together.
const CORRECTION_START_RE = /^(?:no\b|wait\b|sorry\b|i\s+mean(?:t)?\b|actually\b|rather\b|or\s+rather\b|make\s+(?:that|it)\b|scratch\s+that\b|delete\s+that\b)/i;
const ABBREVIATION_END_RE = /(?:(?:\b\p{L}\.){2,}|\b(?:Mr|Mrs|Ms|Dr|Prof|St|vs|etc|Jr|Sr|Inc|Ltd|Corp)\.)$/iu;
const SENTENCE_END_RE = /([.?!।])[ \t]+(?![ \t\r\n])/g;

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  let cursor = 0;

  for (const match of text.matchAll(SENTENCE_END_RE)) {
    const matchIndex = match.index ?? 0;
    const mark = match[1];
    if (mark === "." && ABBREVIATION_END_RE.test(text.slice(0, matchIndex + 1))) {
      continue;
    }
    const sentence = text.slice(cursor, matchIndex + 1).trim();
    if (sentence) sentences.push(sentence);
    cursor = matchIndex + match[0].length;
  }

  const tail = text.slice(cursor).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

/** Splits long transcripts on sentence boundaries into at most 4 balanced chunks for parallel formatting. */
export function splitForFormatting(text: string): string[] {
  const totalWords = countWords(text);
  if (totalWords < MIN_WORDS_TO_CHUNK) return [text];
  if (ENUMERATION_CUE_RE.test(text)) return [text];

  const sentences = splitSentences(text);
  if (sentences.length <= 1) return [text];

  const targetWords = Math.max(MIN_WORDS_PER_CHUNK, Math.ceil(totalWords / MAX_FORMAT_CHUNKS));
  const chunks: string[] = [];
  let currentSentences: string[] = [];
  let currentWords = 0;

  for (let index = 0; index < sentences.length; index += 1) {
    const sentence = sentences[index]!;
    currentSentences.push(sentence);
    currentWords += countWords(sentence);

    const next = sentences[index + 1];
    if (chunks.length < MAX_FORMAT_CHUNKS - 1 && next && currentWords >= targetWords && !CORRECTION_START_RE.test(next)) {
      chunks.push(currentSentences.join(" "));
      currentSentences = [];
      currentWords = 0;
    }
  }

  if (currentSentences.length > 0) {
    chunks.push(currentSentences.join(" "));
  }

  return chunks.length > 1 ? chunks : [text];
}
