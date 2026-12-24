import { HESITATION_WORDS } from "@shared/contentGuard";

const MIN_ALREADY_CLEAN_WORDS = 4;
const MAX_ALREADY_CLEAN_WORDS = 8;

const SELF_CORRECTION_CUE_RE = /\b(?:sorry|i\s+mean|no,?\s+wait|actually|rather|scratch\s+that|delete\s+that|make\s+that|wait)\b/i;
const COMMA_NO_COMMA_RE = /,\s*no\s*,/i;
const ENUM_OR_LAYOUT_CUE_RE = /\b(?:first(?:ly)?|second(?:ly)?|third(?:ly)?|point\s+(?:one|1)|item\s+(?:one|1)|number\s+(?:one|1)|new\s+line|new\s+paragraph|bullet)\b/i;
const DEVANAGARI_RE = /[\u0900-\u097F]/;
const CUT_OFF_WORD_RE = /\p{Script=Latin}+-{1,2}(?=\s)/u;
const STARTS_UPPERCASE_RE = /^\p{Lu}/u;
const ENDS_TERMINAL_PUNCTUATION_RE = /[.?!]$/;
const LOWERCASE_I_RE = /\bi(?:['’](?:m|ve|ll|d))?\b/;
const APOSTROPHE_LESS_CONTRACTION_RE = /\b(?:dont|cant|wont|didnt|doesnt|isnt|arent|wasnt|werent|havent|hasnt|hadnt|shouldnt|wouldnt|couldnt|im|ive|youre|theyre|thats|whats|theres)\b/i;
const TITLE_CASE_WORD_RE = /^\p{Lu}\p{Ll}/u;
const MAX_TITLE_CASE_WORDS_AFTER_FIRST = 1;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasFillerOrHesitation(text: string, fillers: readonly string[]): boolean {
  const candidates = new Set<string>();
  for (const word of HESITATION_WORDS) {
    const normalized = word.trim().toLowerCase();
    if (normalized) candidates.add(normalized);
  }
  for (const filler of fillers) {
    const normalized = filler.trim().toLowerCase();
    if (normalized) candidates.add(normalized);
  }
  if (candidates.size === 0) return false;

  const alternation = [...candidates]
    .map((candidate) => escapeRegExp(candidate).replace(/\\\s+|\s+/g, "\\s+"))
    .join("|");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternation})(?![\\p{L}\\p{N}])`, "iu");
  return pattern.test(text);
}

function hasAdjacentRepeat(words: readonly string[]): boolean {
  const tokens = words
    .map((word) => word.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "").toLowerCase())
    .filter(Boolean);

  for (let size = 1; size <= 3; size += 1) {
    for (let start = 0; start + size * 2 <= tokens.length; start += 1) {
      let matches = true;
      for (let offset = 0; offset < size; offset += 1) {
        if (tokens[start + offset] !== tokens[start + size + offset]) {
          matches = false;
          break;
        }
      }
      if (matches) return true;
    }
  }
  return false;
}

/** True when a short transcript is already capitalized and punctuated with no fillers, repeats, Title Case, contractions needing apostrophes, or cues, so LLM cleanup can be skipped. */
export function isAlreadyClean(text: string, fillers: readonly string[]): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (!STARTS_UPPERCASE_RE.test(trimmed) || !ENDS_TERMINAL_PUNCTUATION_RE.test(trimmed)) return false;

  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length < MIN_ALREADY_CLEAN_WORDS || words.length > MAX_ALREADY_CLEAN_WORDS) return false;

  if (DEVANAGARI_RE.test(trimmed)) return false;
  if (CUT_OFF_WORD_RE.test(trimmed)) return false;
  if (LOWERCASE_I_RE.test(trimmed)) return false;
  if (APOSTROPHE_LESS_CONTRACTION_RE.test(trimmed)) return false;
  if (words.slice(1).filter((word) => TITLE_CASE_WORD_RE.test(word)).length > MAX_TITLE_CASE_WORDS_AFTER_FIRST) return false;
  if (SELF_CORRECTION_CUE_RE.test(trimmed) || COMMA_NO_COMMA_RE.test(trimmed)) return false;
  if (ENUM_OR_LAYOUT_CUE_RE.test(trimmed)) return false;
  if (hasFillerOrHesitation(trimmed, fillers)) return false;
  if (hasAdjacentRepeat(words)) return false;

  return true;
}
