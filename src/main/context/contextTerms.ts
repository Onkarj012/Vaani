const MAX_CONTEXT_WINDOW_CHARS = 2_000;
const MAX_CONTEXT_TERMS = 12;
const MIN_TERM_LENGTH = 3;
const MAX_TERM_LENGTH = 40;

const EMAIL_MASK_RE = /\S*@\S*?(?=[.,;:!?)'"\]]*(?:\s|$))/g;
const URL_MASK_RE = /(?:https?:\/\/|www\.)\S*?(?=[.,;:!?)'"\]]*(?:\s|$))/gi;
const TOKEN_RE = /[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*/g;
const SECRET_PREFIX_RE = /^(?:sk-|sk_|pk_|rk_|gsk_|ghp_|gho_|ghu_|ghs_|xox[abps]-|aiza|akia)/i;
const CAMEL_OR_PASCAL_RE = /^[A-Za-z]+$/;
const SNAKE_OR_KEBAB_RE = /^(?:[A-Za-z]+(?:_[A-Za-z]+)+|[A-Za-z]+(?:-[A-Za-z]+)+)$/;
const FILENAME_RE = /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)*\.[A-Za-z]{1,6}$/;
const CAPITALIZED_WORD_RE = /^[A-Z][A-Za-z]+$/;

const NON_FILE_TLDS = new Set(["com", "net", "org", "edu", "gov", "info", "biz"]);
const IGNORED_ABBREVIATIONS = new Set(["e.g", "i.e", "a.m", "p.m", "u.s", "u.k"]);
const SINGLE_CHAR_FILE_EXTS = new Set(["c", "h", "m", "r", "s"]);

function countLowerToUpper(value: string): number {
  let count = 0;
  for (let i = 1; i < value.length; i += 1) {
    const prev = value[i - 1]!;
    const curr = value[i]!;
    if (prev >= "a" && prev <= "z" && curr >= "A" && curr <= "Z") {
      count += 1;
    }
  }
  return count;
}

function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function isLikelySecretToken(token: string): boolean {
  if (SECRET_PREFIX_RE.test(token)) return true;
  if (token.length < 24) return false;
  const hasLower = /[a-z]/.test(token);
  const hasUpper = /[A-Z]/.test(token);
  const hasMixedCase = hasLower && hasUpper;
  if (hasMixedCase && (countLowerToUpper(token) >= 5 || shannonEntropy(token) >= 4.1 || /[_-]/.test(token))) {
    return true;
  }
  if (token.length >= 28 && !/[_.-]/.test(token)) return true;
  return false;
}

function isFilenameToken(token: string): boolean {
  if (!FILENAME_RE.test(token)) return false;
  if (IGNORED_ABBREVIATIONS.has(token.toLowerCase())) return false;
  const lastDot = token.lastIndexOf(".");
  const stem = token.slice(0, lastDot);
  const ext = token.slice(lastDot + 1);
  if (NON_FILE_TLDS.has(ext.toLowerCase())) return false;
  if (ext.length === 1 && !SINGLE_CHAR_FILE_EXTS.has(ext.toLowerCase())) return false;
  // Require lowercase extension or all-caps stem (e.g. CLAUDE.md, README.MD) so "Hello.World" does not match.
  return ext === ext.toLowerCase() || stem === stem.toUpperCase();
}

function isAtSentenceOrLineStart(text: string, index: number): boolean {
  const before = text.slice(0, index).replace(/[ \t"'“‘(\[]+$/, "");
  return before.length === 0 || /[\r\n.!?…।॥]$/.test(before);
}

function isHighSignalTerm(token: string, sanitizedText: string, index: number): boolean {
  if (isFilenameToken(token)) return true;
  if (CAMEL_OR_PASCAL_RE.test(token) && /[a-z][A-Z]/.test(token)) return true;
  if (SNAKE_OR_KEBAB_RE.test(token)) return true;
  if (CAPITALIZED_WORD_RE.test(token) && !isAtSentenceOrLineStart(sanitizedText, index)) return true;
  return false;
}

/**
 * Extracts up to 12 high-signal identifier, filename, or mid-sentence proper-noun terms
 * from the tail of the focused text field while dropping emails, URLs, digits, and secrets.
 */
export function extractContextTerms(
  value: string | null | undefined,
  existingTerms?: readonly string[],
): string[] {
  if (!value) return [];
  const windowText = value.slice(-MAX_CONTEXT_WINDOW_CHARS);
  if (!windowText.trim()) return [];

  const sanitized = windowText.replace(EMAIL_MASK_RE, " ").replace(URL_MASK_RE, " ");
  const seen = new Set<string>(
    (existingTerms ?? [])
      .map((term) => term.trim().toLowerCase())
      .filter(Boolean),
  );
  const terms: string[] = [];

  for (const match of sanitized.matchAll(TOKEN_RE)) {
    const token = match[0];
    const index = match.index ?? 0;
    if (token.length < MIN_TERM_LENGTH || token.length > MAX_TERM_LENGTH) continue;
    if (/\d/.test(token)) continue;
    if (isLikelySecretToken(token)) continue;
    if (!isHighSignalTerm(token, sanitized, index)) continue;

    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(token);
    if (terms.length >= MAX_CONTEXT_TERMS) break;
  }

  return terms;
}
