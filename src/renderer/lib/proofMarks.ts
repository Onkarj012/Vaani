import type { CustomCorrection } from "@shared/types";

// One piece of the proof view: what Vaani kept, dropped, or rewrote between the raw transcript and the typed text.
export type ProofToken =
  | { kind: "same"; text: string }
  | { kind: "filler"; text: string }
  | { kind: "scratched"; text: string }
  | { kind: "command"; text: string }
  | { kind: "removed"; text: string }
  | { kind: "fix"; from: string; to: string; dictionary: boolean }
  | { kind: "added"; text: string }
  | { kind: "break"; text: string };

export interface ProofSummary {
  fillers: number;
  dictionaryFixes: number;
  rewrites: number;
  scratched: number;
  changed: boolean;
}

export interface ProofOptions {
  fillers: readonly string[];
  corrections: readonly Pick<CustomCorrection, "spoken" | "written" | "enabled">[];
}

const COMPILED_MARKER = Symbol("compiledProofOptions");

export interface CompiledProofOptions {
  readonly [COMPILED_MARKER]: true;
  readonly fillersByFirst: ReadonlyMap<string, readonly (readonly string[])[]>;
  readonly correctionPairs: ReadonlySet<string>;
}

// Past this many word pairs the word diff gets slow, so long dictations show the typed text unmarked.
const MAX_DIFF_CELLS = 1_000_000;
const COMMANDS = [["scratch", "that"]] as const;

const norm = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const words = (text: string) => text.split(/\s+/).filter(Boolean);
const phraseKey = (text: string) => words(text).map(norm).filter(Boolean).join(" ");

let lcsScratch = new Uint16Array(0);

function getLcsBuffer(size: number): Uint16Array {
  if (lcsScratch.length < size) {
    lcsScratch = new Uint16Array(size);
  }
  return lcsScratch;
}

function isCompiledOptions(
  options: ProofOptions | CompiledProofOptions,
): options is CompiledProofOptions {
  return COMPILED_MARKER in options;
}

// Pre-normalizes fillers and enabled dictionary rules once so repeated diffs stay O(1) on lookups.
export function compileProofOptions(options: ProofOptions): CompiledProofOptions {
  const fillersByFirst = new Map<string, string[][]>();
  const fillerPhrases = options.fillers
    .map((f) => words(f).map(norm).filter(Boolean))
    .filter((p) => p.length > 0)
    .sort((x, y) => y.length - x.length);
  for (const phrase of fillerPhrases) {
    const first = phrase[0]!;
    const bucket = fillersByFirst.get(first);
    if (bucket) bucket.push(phrase);
    else fillersByFirst.set(first, [phrase]);
  }

  const correctionPairs = new Set<string>();
  for (const c of options.corrections) {
    if (c.enabled === false) continue;
    correctionPairs.add(`${phraseKey(c.spoken)}\0${phraseKey(c.written)}`);
  }

  return {
    [COMPILED_MARKER]: true,
    fillersByFirst,
    correctionPairs,
  };
}

// Diffs the raw transcript against the typed text word by word and labels each change.
export function buildProof(
  raw: string,
  cleaned: string,
  options: ProofOptions | CompiledProofOptions,
): ProofToken[] {
  const a = words(raw);
  // Each typed word with the line break (and indent) before it, so paragraphs and lists keep their shape.
  const b: string[] = [];
  const breaks: string[] = [];
  const typedRe = /(\s*)(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = typedRe.exec(cleaned)) !== null) {
    const idx = b.length;
    b.push(match[2]!);
    breaks.push(idx > 0 && match[1]!.includes("\n") ? match[1]! : "");
  }
  const n = a.length;
  const m = b.length;
  if (n * m > MAX_DIFF_CELLS) return [{ kind: "same", text: cleaned }];

  const ka = a.map(norm);
  const kb = b.map(norm);

  // Fast path: when every normalized word matches in order, only case/punctuation/linebreaks changed.
  if (n === m) {
    let allMatch = true;
    for (let k = 0; k < n; k++) {
      if (!ka[k] || ka[k] !== kb[k]) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      const tokens: ProofToken[] = [];
      let same: string[] = [];
      for (let j = 0; j < m; j++) {
        if (breaks[j]) {
          if (same.length) {
            tokens.push({ kind: "same", text: same.join(" ") });
            same = [];
          }
          tokens.push({ kind: "break", text: breaks[j]! });
        }
        same.push(b[j]!);
      }
      if (same.length) tokens.push({ kind: "same", text: same.join(" ") });
      return tokens;
    }
  }

  const compiled = isCompiledOptions(options) ? options : compileProofOptions(options);
  const { fillersByFirst, correctionPairs } = compiled;

  const tokens: ProofToken[] = [];
  let same: string[] = [];
  const push = (token: ProofToken) => {
    if (same.length) tokens.push({ kind: "same", text: same.join(" ") });
    same = [];
    tokens.push(token);
  };

  // Length of the longest filler phrase that starts at dels[i], or 0.
  const fillerAt = (delKeys: string[], i: number) => {
    const first = delKeys[i];
    if (!first) return 0;
    const candidates = fillersByFirst.get(first);
    if (!candidates) return 0;
    for (const phrase of candidates) {
      let matched = true;
      for (let k = 1; k < phrase.length; k++) {
        if (delKeys[i + k] !== phrase[k]) {
          matched = false;
          break;
        }
      }
      if (matched) return phrase.length;
    }
    return 0;
  };

  // Pure deletions: fillers, a "scratch that" with the words it cancelled, or other dropped words.
  const flushDeletion = (dels: string[], delKeys: string[]) => {
    for (const cmd of COMMANDS) {
      let at = -1;
      for (let i = 0; i <= delKeys.length - cmd.length; i++) {
        let ok = true;
        for (let k = 0; k < cmd.length; k++) {
          if (delKeys[i + k] !== cmd[k]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          at = i;
          break;
        }
      }
      if (at >= 0) {
        if (at > 0) push({ kind: "scratched", text: dels.slice(0, at).join(" ") });
        push({ kind: "command", text: dels.slice(at, at + cmd.length).join(" ") });
        if (at + cmd.length < dels.length) {
          flushDeletion(dels.slice(at + cmd.length), delKeys.slice(at + cmd.length));
        }
        return;
      }
    }
    let other: string[] = [];
    for (let i = 0; i < dels.length;) {
      const len = fillerAt(delKeys, i);
      if (len === 0) { other.push(dels[i]!); i++; continue; }
      if (other.length) push({ kind: "removed", text: other.join(" ") });
      other = [];
      push({ kind: "filler", text: dels.slice(i, i + len).join(" ") });
      i += len;
    }
    if (other.length) push({ kind: "removed", text: other.join(" ") });
  };

  const flush = (dels: string[], delKeys: string[], ins: string[], insKeys: string[]) => {
    if (!dels.length && !ins.length) return;
    if (!ins.length) { flushDeletion(dels, delKeys); return; }
    let start = 0;
    for (let len = fillerAt(delKeys, start); len > 0 && start < dels.length; len = fillerAt(delKeys, start)) {
      push({ kind: "filler", text: dels.slice(start, start + len).join(" ") });
      start += len;
    }
    if (start >= dels.length) { push({ kind: "added", text: ins.join(" ") }); return; }
    const from = start === 0 ? dels : dels.slice(start);
    const fromKey = (start === 0 ? delKeys : delKeys.slice(start)).filter(Boolean).join(" ");
    const toKey = insKeys.filter(Boolean).join(" ");
    const dictionary = correctionPairs.has(`${fromKey}\0${toKey}`);
    push({ kind: "fix", from: from.join(" "), to: ins.join(" "), dictionary });
  };

  // Map normalized words to small ints (0 = empty/non-matching) so the LCS DP compares ints in a flat typed array.
  const wordIds = new Map<string, number>();
  let nextId = 1;
  const idA = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const key = ka[i]!;
    if (!key) continue;
    let id = wordIds.get(key);
    if (id === undefined) {
      id = nextId++;
      wordIds.set(key, id);
    }
    idA[i] = id;
  }
  const idB = new Int32Array(m);
  for (let j = 0; j < m; j++) {
    const key = kb[j]!;
    if (!key) continue;
    let id = wordIds.get(key);
    if (id === undefined) {
      id = nextId++;
      wordIds.set(key, id);
    }
    idB[j] = id;
  }

  // Longest common subsequence over normalized words, filled from the end so the walk below goes forward.
  const stride = m + 1;
  const lcs = getLcsBuffer((n + 1) * stride);
  const lastRow = n * stride;
  for (let j = 0; j <= m; j++) lcs[lastRow + j] = 0;
  for (let i = 0; i < n; i++) lcs[i * stride + m] = 0;

  for (let i = n - 1; i >= 0; i--) {
    const ai = idA[i]!;
    const row = i * stride;
    const nextRow = row + stride;
    for (let j = m - 1; j >= 0; j--) {
      if (ai !== 0 && ai === idB[j]) {
        lcs[row + j] = lcs[nextRow + j + 1]! + 1;
      } else {
        const down = lcs[nextRow + j]!;
        const right = lcs[row + j + 1]!;
        lcs[row + j] = down >= right ? down : right;
      }
    }
  }

  // Drops raw words whenever that costs no match, so a repeated phrase lines up with its last take (what "scratch that" keeps).
  let dels: string[] = [];
  let delKeys: string[] = [];
  let ins: string[] = [];
  let insKeys: string[] = [];
  let i = 0, j = 0;
  // Ends the current run at a line break in the typed text and emits the break.
  const lineBreak = () => {
    if (!breaks[j]) return;
    flush(dels, delKeys, ins, insKeys);
    dels = []; delKeys = []; ins = []; insKeys = [];
    push({ kind: "break", text: breaks[j]! });
  };
  while (i < n || j < m) {
    if (i < n && lcs[(i + 1) * stride + j] === lcs[i * stride + j]) {
      dels.push(a[i]!); delKeys.push(ka[i]!); i++;
    } else if (i < n && j < m && idA[i] !== 0 && idA[i] === idB[j]) {
      flush(dels, delKeys, ins, insKeys);
      dels = []; delKeys = []; ins = []; insKeys = [];
      lineBreak();
      same.push(b[j]!); i++; j++;
    } else {
      lineBreak();
      ins.push(b[j]!); insKeys.push(kb[j]!); j++;
    }
  }
  flush(dels, delKeys, ins, insKeys);
  if (same.length) tokens.push({ kind: "same", text: same.join(" ") });
  return tokens;
}

// Counts for the legend under the proof view and the one-line summary in lists.
export function summarizeProof(tokens: ProofToken[]): ProofSummary {
  const count = (pred: (t: ProofToken) => boolean) => tokens.filter(pred).length;
  return {
    fillers: count((t) => t.kind === "filler"),
    dictionaryFixes: count((t) => t.kind === "fix" && t.dictionary),
    rewrites: count((t) => (t.kind === "fix" && !t.dictionary) || t.kind === "added" || t.kind === "removed"),
    scratched: count((t) => t.kind === "scratched" || t.kind === "command"),
    changed: tokens.some((t) => t.kind !== "same" && t.kind !== "break"),
  };
}

// Short "2 fillers, 1 fix" line for list rows; empty when only punctuation changed.
export function proofSummaryLine(summary: ProofSummary): string {
  const parts: string[] = [];
  if (summary.fillers) parts.push(`${summary.fillers} filler${summary.fillers > 1 ? "s" : ""}`);
  const fixes = summary.dictionaryFixes + summary.rewrites;
  if (fixes) parts.push(`${fixes} fix${fixes > 1 ? "es" : ""}`);
  if (summary.scratched) parts.push("scratch");
  return parts.join(", ");
}
