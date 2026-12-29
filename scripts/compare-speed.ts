// Times Vaani's own work from key release to text in two checkouts, and prints a Markdown report.
// Usage: bun scripts/compare-speed.ts <checkout to compare against>
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

interface CaseResult {
  name: string;
  times: number[];
  requests: number;
}

const base = process.argv[2];
if (!base) {
  console.error("Usage: bun scripts/compare-speed.ts <checkout to compare against>");
  process.exit(2);
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return sorted.length % 2 ? sorted[Math.floor(middle)]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

function measure(source: string): CaseResult[] {
  const output = mkdtempSync(join(tmpdir(), "vaani-speed-output-"));
  try {
    execFileSync("bunx", ["vitest", "run", "--silent", "--config", "vitest.speed.config.ts"], {
      env: { ...process.env, SPEED_SOURCE: resolve(source), SPEED_OUTPUT: output },
      stdio: ["ignore", "ignore", "inherit"],
    });
    return readdirSync(output).map((file) => JSON.parse(readFileSync(join(output, file), "utf8")) as CaseResult);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

// Alternating the order cancels out a machine that slows down or speeds up during the job.
const runs = { before: [] as CaseResult[][], after: [] as CaseResult[][] };
for (const side of ["before", "after", "after", "before", "before", "after", "after", "before"] as const) {
  runs[side].push(measure(side === "before" ? base : "."));
}

const rows = runs.after[0]!.map(({ name }) => {
  const summarize = (side: CaseResult[][]) => {
    const results = side.map((run) => run.find((result) => result.name === name)!);
    const medians = results.map((result) => median(result.times));
    return { time: median(medians), spread: Math.max(...medians) - Math.min(...medians), requests: results[0]!.requests };
  };
  const before = summarize(runs.before);
  const after = summarize(runs.after);
  const change = after.time - before.time;
  const noise = Math.max(before.spread, after.spread);
  const verdict = Math.abs(change) <= noise ? "No clear change" : change > 0 ? "Slower" : "Faster";
  const requests = before.requests === after.requests ? `${after.requests}` : `${before.requests} → ${after.requests}`;
  return `| ${name} | ${before.time.toFixed(1)} ms | ${after.time.toFixed(1)} ms | ${change >= 0 ? "+" : ""}${change.toFixed(1)} ms | ±${noise.toFixed(1)} ms | ${verdict} | ${requests} |`;
});

console.log(`### Dictation speed

| Case | main | This PR | Change | Normal variation | Result | Requests |
|---|---|---|---|---|---|---|
${rows.join("\n")}

Time from releasing the key to the text being ready to type. Speech and cleanup are fake services that each take 40 ms. This leaves out the microphone, the network and typing into a real app. It never blocks a merge.`);
