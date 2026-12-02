// Runs the belief reader against the real API on the labelled windows and reports, per model and split,
// detection precision and recall, field accuracy, validation, latency and cost.
// Usage: npm run eval:reader -w server -- [model ...]
import { findAsset } from "../../src/basket/event.ts";
import type { Belief } from "../../src/basket/types.ts";
import { readerConfig } from "../../src/reader/config.ts";
import { readWindow } from "../../src/reader/reader.ts";
import type { Reading } from "../../src/reader/reader.ts";
import { loadWindows, now } from "./windows.ts";
import type { ExpectedBelief, LabelledWindow } from "./windows.ts";

// USD per 1M tokens, standard tier, short context, from developers.openai.com/api/docs/pricing on 2 Dec 2026.
const prices: Record<string, { input: number; cached: number; output: number }> = {
  "gpt-6.2-sol": { input: 2, cached: 0.1, output: 10 },
  "gpt-5.4-mini": { input: 0.75, cached: 0.075, output: 4.5 },
  "gpt-5.6-luna": { input: 0.2, cached: 0.02, output: 1.2 },
};
const maxSpendUsd = 1.5;
const concurrency = 4;
const fields = ["memberId", "direction", "confidence", "horizon", "tell"] as const;

interface Result {
  labelled: LabelledWindow;
  reading?: Reading;
  failed?: string;
  ms: number;
  usd: number;
}

function costOf(model: string, reading: Reading | undefined): number {
  const price = prices[model];
  if (!price || !reading?.usage) return 0;
  const cached = reading.usage.input_tokens_details.cached_tokens;
  return ((reading.usage.input_tokens - cached) * price.input + cached * price.cached
    + reading.usage.output_tokens * price.output) / 1_000_000;
}

function sameSubject(subject: string, expected: string[]): boolean {
  const symbol = findAsset(subject);
  if (symbol || findAsset(expected[0] ?? "")) return symbol !== undefined && findAsset(expected[0] ?? "") === symbol;
  const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
  return expected.some((alias) => normalize(subject).includes(normalize(alias)));
}

function fieldMatches(field: (typeof fields)[number], belief: Belief, expected: ExpectedBelief): boolean {
  if (field !== "tell") return belief[field] === expected[field];
  if (belief.tell === null || expected.tell === null) return belief.tell === expected.tell;
  const [got, want] = [belief.tell.toLowerCase(), expected.tell.toLowerCase()];
  return got.includes(want) || want.includes(got);
}

function match(result: Result) {
  const predicted = [...(result.reading?.beliefs ?? [])];
  const pairs: [ExpectedBelief, Belief][] = [];
  const missed: ExpectedBelief[] = [];
  for (const expected of result.labelled.expected) {
    const candidates = predicted.filter((belief) => sameSubject(belief.subject, expected.subjects));
    const best = candidates.find((belief) => belief.memberId === expected.memberId && belief.direction === expected.direction)
      ?? candidates.find((belief) => belief.memberId === expected.memberId) ?? candidates[0];
    if (best) {
      pairs.push([expected, best]);
      predicted.splice(predicted.indexOf(best), 1);
    } else {
      missed.push(expected);
    }
  }
  return { pairs, missed, extra: predicted };
}

async function runModel(model: string, windows: LabelledWindow[], spent: { usd: number }): Promise<Result[]> {
  const results: Result[] = [];
  const queue = [...windows];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let labelled = queue.shift(); labelled; labelled = queue.shift()) {
      if (spent.usd > maxSpendUsd) {
        results.push({ labelled, failed: "spend cap", ms: 0, usd: 0 });
        continue;
      }
      const start = performance.now();
      try {
        const reading = await readWindow(labelled.window, now, { model });
        const usd = costOf(model, reading);
        spent.usd += usd;
        results.push({ labelled, reading, ms: performance.now() - start, usd });
      } catch (error) {
        results.push({ labelled, failed: error instanceof Error ? error.message : "error", ms: performance.now() - start, usd: 0 });
      }
    }
  }));
  return results;
}

const percent = (part: number, whole: number) => (whole === 0 ? "–" : `${Math.round((100 * part) / whole)}%`);

function summarize(model: string, split: string, results: Result[]): string {
  let truePositives = 0, expectedCount = 0, predictedCount = 0, drops = 0, failed = 0;
  const right = Object.fromEntries(fields.map((field) => [field, 0])) as Record<(typeof fields)[number], number>;
  let fullyRight = 0;
  for (const result of results) {
    const { pairs } = match(result);
    truePositives += pairs.length;
    expectedCount += result.labelled.expected.length;
    predictedCount += result.reading?.beliefs.length ?? 0;
    drops += result.reading?.drops.length ?? 0;
    if (result.failed) failed += 1;
    for (const [expected, belief] of pairs) {
      for (const field of fields) if (fieldMatches(field, belief, expected)) right[field] += 1;
      if (fields.every((field) => fieldMatches(field, belief, expected))) fullyRight += 1;
    }
  }
  const latencies = results.filter((result) => result.reading).map((result) => result.ms).sort((a, b) => a - b);
  const median = latencies.length ? latencies[Math.floor(latencies.length / 2)] ?? 0 : 0;
  const usd = results.reduce((total, result) => total + result.usd, 0);
  return `| ${model} | ${split} | ${results.length} | ${percent(truePositives, predictedCount)} | ${percent(truePositives, expectedCount)} | `
    + fields.map((field) => percent(right[field], truePositives)).join(" | ")
    + ` | ${percent(fullyRight, truePositives)} | ${predictedCount}/${predictedCount + drops} | ${failed} | ${(median / 1000).toFixed(1)}s`
    + ` | $${(usd / Math.max(1, results.length - failed)).toFixed(4)} |`;
}

function misreads(results: Result[]): string[] {
  const lines: string[] = [];
  for (const result of results) {
    const id = `${result.labelled.split}/${result.labelled.id}`;
    if (result.failed) lines.push(`${id}: read failed (${result.failed})`);
    for (const drop of result.reading?.drops ?? []) lines.push(`${id}: dropped ${drop.reason} (message ${drop.messageId ?? "?"})`);
    const { pairs, missed, extra } = match(result);
    for (const expected of missed) lines.push(`${id}: missed ${expected.subjects[0]} ${expected.direction} by ${expected.memberId}`);
    for (const belief of extra) lines.push(`${id}: extra ${belief.subject} ${belief.direction} by ${belief.memberId} (message ${belief.messageIds[0]})`);
    for (const [expected, belief] of pairs) {
      const wrong = fields.filter((field) => !fieldMatches(field, belief, expected))
        .map((field) => `${field} ${String(belief[field])} (want ${String(expected[field])})`);
      if (wrong.length) lines.push(`${id}: ${belief.subject}: ${wrong.join(", ")}`);
    }
  }
  return lines;
}

const models = process.argv.slice(2).length ? process.argv.slice(2) : [readerConfig.model];
const unpriced = models.filter((model) => !prices[model]);
if (unpriced.length) throw new Error(`No price for ${unpriced.join(", ")}`);
if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set");

const windows = loadWindows();
const spent = { usd: 0 };
const rows: string[] = [];
for (const model of models) {
  const results = await runModel(model, windows, spent);
  for (const split of ["train", "heldout"] as const) {
    rows.push(summarize(model, split, results.filter((result) => result.labelled.split === split)));
  }
  console.log(`\n${model} misreads:\n${misreads(results).sort().join("\n") || "none"}`);
}
console.log(`\nreasoning effort ${readerConfig.reasoningEffort}; the prompt's examples come from train, so read heldout for accuracy.`);
console.log("| model | split | windows | precision | recall | member | direction | confidence | horizon | tell | all fields | quotes valid | failed | median latency | cost per call |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
console.log(rows.join("\n"));
console.log(`\ntotal spent: $${spent.usd.toFixed(4)}`);
