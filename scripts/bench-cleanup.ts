// Synthetic latency and outcome benchmark for transcript cleanup formatting.
// Usage: bun scripts/bench-cleanup.ts [--provider <groq-llm|openrouter|anthropic|openai-llm|mock>] [--model <id>] [--runs <N>] [--style <plain|developer|casual|formal|email>] [--show-styles]

import { DEFAULT_SETTINGS } from "@shared/defaults";
import { defaultModelFor } from "@shared/modelList";
import type { Settings } from "@shared/types";
import { waitWithAbort } from "@main/cancellation";
import { getProviderRegistry } from "@main/providers";
import { ALREADY_CLEAN_REASON, FORMATTED_REASON, liveFormattingTimeoutMs, styleRule } from "@main/providers/formatting-constants";
import { formatterResult, type FormattingProvider } from "@main/providers/types";
import { cleanupText, removeSpeechNoise } from "@main/text/cleanup";
import { TranscriptionDeadlineExceededError, TranscriptionService } from "@main/transcription";

type Bucket = "short" | "medium" | "long";
type ProviderChoice = "groq-llm" | "openrouter" | "anthropic" | "openai-llm" | "mock";
type StyleChoice = Settings["stylePreset"];

const STYLE_CHOICES: readonly StyleChoice[] = ["plain", "developer", "casual", "formal", "email"];

interface BenchmarkFixture {
  id: string;
  bucket: Bucket;
  text: string;
}

interface SampleOutcome {
  latencyMs: number;
  status: "ran" | "skipped" | "rejected" | "failed" | "timeout";
  alreadyCleanSkip: boolean;
}

const PROVIDER_ENV_VARS: Record<Exclude<ProviderChoice, "mock">, string> = {
  "groq-llm": "GROQ_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  "openai-llm": "OPENAI_API_KEY",
};

const FIXTURES: readonly BenchmarkFixture[] = [
  // 4 short (6-8 words: 2 clean + 2 with fillers/correction)
  { id: "short-1", bucket: "short", text: "Please send the quarterly report before Friday." },
  { id: "short-2", bucket: "short", text: "Meet me in the main conference room." },
  { id: "short-3", bucket: "short", text: "Um please send the updated file today." },
  { id: "short-4", bucket: "short", text: "Send the draft Monday, sorry, Tuesday morning." },

  // 4 medium (25-35 words with fillers + self-correction)
  {
    id: "medium-1",
    bucket: "medium",
    text: "Um so we need to deploy the staging build by Thursday afternoon, sorry, Friday morning so the QA team can verify the checkout flow and uh sign off before release.",
  },
  {
    id: "medium-2",
    bucket: "medium",
    text: "Please ask Priya to review the pull request, uh wait, ask Rohan instead because he wrote the migration script and um knows every edge case in the billing table.",
  },
  {
    id: "medium-3",
    bucket: "medium",
    text: "Actually let us schedule the design review for ten thirty tomorrow, I mean eleven fifteen, and um remind everyone to bring their notes on the onboarding screen changes.",
  },
  {
    id: "medium-4",
    bucket: "medium",
    text: "We finished the API benchmark this morning, uh no, yesterday evening, and the latency dropped by forty percent after we removed the blocking disk read from the request path.",
  },

  // 4 long (90-110 words across 6-8 sentences with numbers, negation, and an "I mean" correction)
  {
    id: "long-1",
    bucket: "long",
    text: [
      "The new audio capture pipeline ran across 14 test machines overnight without dropping a single buffer frame.",
      "Our baseline queue previously stalled for 450 milliseconds whenever background indexing started on macOS.",
      "That delay did not happen once after we moved buffer allocation off the main thread.",
      "We measured median transcription turnaround at 620 milliseconds, I mean 580 milliseconds, for clips under 12 seconds.",
      "Do not merge the fallback timer patch yet because two edge cases in sleep wake recovery are still open.",
      "We will review those 2 remaining traces tomorrow at 10 a.m. and prepare the release candidate before 4 p.m.",
    ].join(" "),
  },
  {
    id: "long-2",
    bucket: "long",
    text: [
      "Last week our support queue received 38 tickets about slow formatting on multi-sentence voice notes.",
      "Half of those notes exceeded 90 words and triggered timeouts because one single request processed every sentence sequentially.",
      "We cannot raise the live timeout above 1500 milliseconds without making the paste feel sluggish.",
      "Instead we split long transcripts into 4 chunks, I mean up to 4 sentence chunks, and run them concurrently.",
      "Short replies with no filler words will not hit the remote formatter at all.",
      "Every number and negation stays checked by the guard so meaning never drifts during parallel cleanup.",
    ].join(" "),
  },
  {
    id: "long-3",
    bucket: "long",
    text: [
      "During Tuesday sprint planning we assigned 5 owners to the billing migration and locked the schema freeze date.",
      "Customer exports do not include archived invoices from 2023 unless the tenant toggles legacy history on.",
      "The batch worker processed 12000 rows per minute in staging without hitting any database lock contention.",
      "Next Monday we will enable the read replica for 15 percent, I mean 25 percent, of European workspaces.",
      "Never run the backfill script during peak morning traffic because retries can double the webhook volume.",
      "Check the dashboard at 9:30 and post the error budget summary in the engineering channel before noon.",
    ].join(" "),
  },
  {
    id: "long-4",
    bucket: "long",
    text: [
      "The desktop updater now verifies every signed archive against two independent checksums before unpacking files.",
      "Older builds did not validate partial downloads when the laptop lost Wi-Fi mid transfer.",
      "That caused 3 failed installs out of every 200 updates on hotel networks last month.",
      "With resume support enabled, each download finishes in under 8 seconds, I mean 6 seconds, on a typical fiber link.",
      "Do not ship the Linux script changes in this release because macOS notarization is our only target right now.",
      "Tag build 2.4.1 once the unit suite passes and notify the release channel by 5 p.m.",
    ].join(" "),
  },
];

function parseCliArgs(argv: readonly string[]): {
  provider: ProviderChoice | null;
  model?: string;
  runs: number;
  style: StyleChoice;
  showStyles: boolean;
} {
  let provider: ProviderChoice | null = null;
  let model: string | undefined;
  let runs = 3;
  let style: StyleChoice = "plain";
  let showStyles = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--provider" && argv[i + 1]) {
      const value = argv[++i] as ProviderChoice;
      if (!["groq-llm", "openrouter", "anthropic", "openai-llm", "mock"].includes(value)) {
        throw new Error(`Unsupported provider "${value}". Expected groq-llm | openrouter | anthropic | openai-llm | mock.`);
      }
      provider = value;
    } else if (arg === "--model" && argv[i + 1]) {
      model = argv[++i];
    } else if (arg === "--runs" && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --runs value "${argv[i]}". Must be a positive integer.`);
      }
      runs = parsed;
    } else if (arg === "--style" && argv[i + 1]) {
      const value = argv[++i] as StyleChoice;
      if (!STYLE_CHOICES.includes(value)) {
        throw new Error(`Unsupported style "${value}". Expected ${STYLE_CHOICES.join(" | ")}.`);
      }
      style = value;
    } else if (arg === "--show-styles") {
      showStyles = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: bun scripts/bench-cleanup.ts [--provider <groq-llm|openrouter|anthropic|openai-llm|mock>] [--model <id>] [--runs <N>] [--style <plain|developer|casual|formal|email>] [--show-styles]",
      );
      process.exit(0);
    }
  }

  return { provider, model, runs, style, showStyles };
}

function resolveProviderAndKey(requested: ProviderChoice | null): { provider: ProviderChoice; apiKey: string } {
  if (!requested || requested === "mock") return { provider: "mock", apiKey: "mock-key" };

  const envVar = PROVIDER_ENV_VARS[requested];
  const apiKey = process.env[envVar]?.trim() ?? "";
  if (!apiKey) {
    throw new Error(`Missing environment variable ${envVar} for provider "${requested}".`);
  }
  return { provider: requested, apiKey };
}

function detectMockStyleFromPrompt(systemPrompt: string | undefined): StyleChoice {
  if (!systemPrompt) return "plain";
  for (const style of STYLE_CHOICES) {
    const rule = styleRule(style);
    if (rule && systemPrompt.includes(rule)) return style;
  }
  return "plain";
}

function applyMockStyleFormatting(text: string, style: StyleChoice, baseSettings: Settings): string {
  const settings: Settings = { ...baseSettings, stylePreset: style };
  if (style === "email") {
    const shaped = text
      .replace(/^(hi|hello|dear)\s+([a-z]+)[,\s]+/i, (_m, greeting: string, name: string) =>
        `${greeting[0]!.toUpperCase()}${greeting.slice(1).toLowerCase()} ${name[0]!.toUpperCase()}${name.slice(1)},\n\n`,
      )
      .replace(/[,\s]+(thanks|thank you|best|regards)[,\s]+([a-z]+)[.!]?$/i, (_m, signoff: string, name: string) =>
        `.\n\n${signoff[0]!.toUpperCase()}${signoff.slice(1).toLowerCase()},\n${name[0]!.toUpperCase()}${name.slice(1)}`,
      )
      .replace(/[,\s]+(thanks|thank you|best|regards)[.!]?$/i, (_m, signoff: string) =>
        `.\n\n${signoff[0]!.toUpperCase()}${signoff.slice(1).toLowerCase()},`,
      );
    return shaped
      .split(/\n{2,}/)
      .map((para, idx, all) => {
        if (idx === 0 && /^(Hi|Hello|Hey|Dear)\s+\S+,$/.test(para.trim())) return para.trim();
        if (idx === all.length - 1 && /^(Thanks|Thank you|Best|Regards),/.test(para.trim())) {
          return para
            .split("\n")
            .map((line) => line.trim())
            .join("\n");
        }
        return cleanupText({ rawText: para, settings: { ...settings, stylePreset: "plain" } });
      })
      .join("\n\n");
  }
  if (style === "formal") {
    const cleaned = cleanupText({ rawText: text, settings });
    return cleaned.replace(/!/g, ".");
  }
  if (style === "developer") {
    // Keep lowercase commands and identifiers intact while removing speech noise.
    return cleanupText({ rawText: text, settings }).replace(/^([A-Z])(?=[a-z]+(?:[A-Z]|\s+(?:status|checkout|push|pull|commit|install|test)))/, (m) => m.toLowerCase());
  }
  return cleanupText({ rawText: text, settings });
}

function createMockFormattingProvider(): FormattingProvider {
  const mockSettings: Settings = { ...DEFAULT_SETTINGS };
  return {
    id: "mock",
    name: "Mock Cleanup (120ms TTFT + 6ms/word)",
    requiresApiKey: false,
    models: [{ id: "mock-fast", name: "Mock Fast" }],
    async format(rawText, options) {
      const trimmed = rawText.trim();
      const words = trimmed ? trimmed.split(/\s+/).length : 0;
      const simulatedMs = 120 + words * 6;
      await waitWithAbort(simulatedMs, options.signal);
      const style = detectMockStyleFromPrompt(options.systemPrompt);
      const cleanedNoise = removeSpeechNoise(trimmed);
      const formatted = applyMockStyleFormatting(cleanedNoise, style, mockSettings);
      return formatterResult("ran", formatted, FORMATTED_REASON);
    },
    async isAvailable() {
      return true;
    },
  };
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

function formatTable(title: string, samplesByBucket: Record<Bucket, SampleOutcome[]>): void {
  console.log(`\n=== ${title} ===`);
  console.log("Bucket  | Count | p50 (ms) | p90 (ms) | Ran | Skipped (Clean) | Rejected | Failed | Timeouts");
  console.log("--------|-------|----------|----------|-----|-----------------|----------|--------|---------");

  const allSamples: SampleOutcome[] = [];
  for (const bucket of ["short", "medium", "long"] as const) {
    const samples = samplesByBucket[bucket];
    allSamples.push(...samples);
    printRow(bucket, samples);
  }
  printRow("total", allSamples);
}

function printRow(label: string, samples: readonly SampleOutcome[]): void {
  const latencies = samples.map((s) => s.latencyMs);
  const p50 = percentile(latencies, 50).toFixed(1);
  const p90 = percentile(latencies, 90).toFixed(1);
  const ran = samples.filter((s) => s.status === "ran").length;
  const skipped = samples.filter((s) => s.status === "skipped").length;
  const cleanSkips = samples.filter((s) => s.alreadyCleanSkip).length;
  const rejected = samples.filter((s) => s.status === "rejected").length;
  const failed = samples.filter((s) => s.status === "failed").length;
  const timeouts = samples.filter((s) => s.status === "timeout").length;

  console.log(
    `${label.padEnd(7)} | ${String(samples.length).padStart(5)} | ${p50.padStart(8)} | ${p90.padStart(8)} | ${String(ran).padStart(3)} | ${`${skipped} (${cleanSkips})`.padStart(15)} | ${String(rejected).padStart(8)} | ${String(failed).padStart(6)} | ${String(timeouts).padStart(8)}`,
  );
}

async function runServiceBench(
  provider: ProviderChoice,
  model: string,
  apiKey: string,
  runs: number,
  style: StyleChoice,
): Promise<Record<Bucket, SampleOutcome[]>> {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    stylePreset: style,
    formattingProvider: provider,
    formattingModel: model,
    providerApiKeys: provider === "mock" ? [] : [{ providerId: provider, key: apiKey }],
    groqApiKey: provider === "groq-llm" ? apiKey : "",
  };
  const service = new TranscriptionService(() => settings);
  const timeoutMs = provider === "mock" ? 5_000 : liveFormattingTimeoutMs(provider);
  const byBucket: Record<Bucket, SampleOutcome[]> = { short: [], medium: [], long: [] };

  for (let run = 0; run < runs; run += 1) {
    for (const fixture of FIXTURES) {
      const startedAt = performance.now();
      try {
        const result = await service.formatTranscriptDetailed(fixture.text, {
          deadlineAt: Date.now() + timeoutMs,
          language: "en",
          stylePreset: style,
        });
        const latencyMs = performance.now() - startedAt;
        const status = result.formatterStatus === "ran"
          ? "ran"
          : result.formatterStatus === "skipped"
            ? "skipped"
            : result.formatterStatus === "rejected"
              ? "rejected"
              : result.formatterStatusReason === "Request timed out."
                ? "timeout"
                : "failed";
        byBucket[fixture.bucket].push({
          latencyMs,
          status,
          alreadyCleanSkip: result.formatterStatusReason === ALREADY_CLEAN_REASON,
        });
      } catch (err) {
        const latencyMs = performance.now() - startedAt;
        const isTimeout = err instanceof TranscriptionDeadlineExceededError;
        byBucket[fixture.bucket].push({
          latencyMs,
          status: isTimeout ? "timeout" : "failed",
          alreadyCleanSkip: false,
        });
      }
    }
  }

  return byBucket;
}

async function runMockBaselineSequential(mockProvider: FormattingProvider, runs: number): Promise<Record<Bucket, SampleOutcome[]>> {
  const byBucket: Record<Bucket, SampleOutcome[]> = { short: [], medium: [], long: [] };
  for (let run = 0; run < runs; run += 1) {
    for (const fixture of FIXTURES) {
      const startedAt = performance.now();
      const result = await mockProvider.format(fixture.text, { fillerWords: DEFAULT_SETTINGS.fillerWords });
      const latencyMs = performance.now() - startedAt;
      byBucket[fixture.bucket].push({
        latencyMs,
        status: result.status === "ran" ? "ran" : "failed",
        alreadyCleanSkip: false,
      });
    }
  }
  return byBucket;
}

const STYLE_DEMO_SAMPLES: ReadonlyArray<{ label: string; text: string }> = [
  {
    label: "Developer command + identifier",
    text: "um check useEffect and run git status in transcription.ts",
  },
  {
    label: "Casual short message",
    text: "hey um sounds good see you at five",
  },
  {
    label: "Casual question",
    text: "how is the build looking",
  },
  {
    label: "Email with greeting and sign-off",
    text: "hi priya uh thanks for reviewing the PR yesterday I will merge it after lunch thanks onkar",
  },
  {
    label: "Formal notice with exclamation",
    text: "um please send the final report by Friday! we appreciate your help!",
  },
];

async function runShowStyles(provider: ProviderChoice, model: string, apiKey: string): Promise<void> {
  if (provider === "mock") {
    getProviderRegistry().registerFormatting(createMockFormattingProvider());
  }

  console.log("=== Resolved Style Prompt Rules ===");
  for (const style of STYLE_CHOICES) {
    const rule = styleRule(style);
    console.log(`- ${style}: ${rule ?? "(none — default prompt unchanged)"}`);
  }

  console.log(`\n=== Side-by-Side Layout Formatting (${provider} / ${model}) ===`);
  const timeoutMs = provider === "mock" ? 5_000 : liveFormattingTimeoutMs(provider);

  for (const sample of STYLE_DEMO_SAMPLES) {
    console.log(`\n[${sample.label}]`);
    console.log(`  raw      : ${JSON.stringify(sample.text)}`);
    for (const style of STYLE_CHOICES) {
      const settings: Settings = {
        ...DEFAULT_SETTINGS,
        stylePreset: style,
        formattingProvider: provider,
        formattingModel: model,
        providerApiKeys: provider === "mock" ? [] : [{ providerId: provider, key: apiKey }],
        groqApiKey: provider === "groq-llm" ? apiKey : "",
      };
      const service = new TranscriptionService(() => settings);
      const trace = await service.formatTranscriptDetailed(sample.text, {
        deadlineAt: Date.now() + timeoutMs,
        language: "en",
        stylePreset: style,
      });
      const finalOutput = cleanupText({ rawText: trace.text, settings, skipCorrections: true });
      const formattedDisplay = JSON.stringify(finalOutput);
      console.log(`  ${style.padEnd(9)}: ${formattedDisplay} (${trace.formatterUsed}/${trace.formatterStatus ?? "none"})`);
    }
  }
}

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  const { provider, apiKey } = resolveProviderAndKey(cli.provider);
  const model = cli.model ?? (provider === "mock" ? "mock-fast" : defaultModelFor("cleanup", provider));

  if (cli.showStyles) {
    await runShowStyles(provider, model, apiKey);
    return;
  }

  if (provider === "mock") {
    const mockProvider = createMockFormattingProvider();
    getProviderRegistry().registerFormatting(mockProvider);
    console.log(`Running cleanup benchmark: provider=mock, model=${model}, style=${cli.style}, runs=${cli.runs} (simulated 120ms TTFT + 6ms/word)`);

    const baseline = await runMockBaselineSequential(mockProvider, cli.runs);
    const pr2 = await runServiceBench("mock", model, apiKey, cli.runs, cli.style);

    formatTable("Before (Sequential Unchunked, No Smart-Skip)", baseline);
    formatTable(`After PR 2+3 (Parallel Chunks + Smart-Skip, style=${cli.style})`, pr2);

    const beforeLongP50 = percentile(baseline.long.map((s) => s.latencyMs), 50);
    const afterLongP50 = percentile(pr2.long.map((s) => s.latencyMs), 50);
    const speedup = afterLongP50 > 0 ? beforeLongP50 / afterLongP50 : 1;
    const cleanSkips = pr2.short.filter((s) => s.alreadyCleanSkip).length;
    console.log(`\nLong bucket p50: ${beforeLongP50.toFixed(1)} ms -> ${afterLongP50.toFixed(1)} ms (${speedup.toFixed(2)}x speedup)`);
    console.log(`Short bucket smart-skips: ${cleanSkips}/${pr2.short.length} (${((cleanSkips / pr2.short.length) * 100).toFixed(0)}%)`);
    return;
  }

  console.log(`Running cleanup benchmark: provider=${provider}, model=${model}, style=${cli.style}, runs=${cli.runs}`);
  const results = await runServiceBench(provider, model, apiKey, cli.runs, cli.style);
  formatTable(`Cleanup (${provider} / ${model}, style=${cli.style})`, results);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
