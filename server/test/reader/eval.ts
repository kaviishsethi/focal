// Runs the belief reader against the real API on the labelled windows and reports, per model, split and kind,
// detection precision and recall, field accuracy, validation, latency and cost.
// Usage: npm run eval:reader -w server -- [model ...]
import { findAsset, resolveInstrument } from "../../src/basket/instruments.ts";
import type { Belief } from "../../src/basket/types.ts";
import { prices, usdOf } from "../../src/reader/cost.ts";
import { readerConfig } from "../../src/reader/config.ts";
import { readWindow } from "../../src/reader/reader.ts";
import type { Reading } from "../../src/reader/reader.ts";
import { loadCatalog } from "../fixtures/load.ts";
import { loadWindows, now } from "./windows.ts";
import type { ExpectedBelief, LabelledWindow } from "./windows.ts";

const maxSpendUsd = 1.5;
const concurrency = 4;
const { instruments } = loadCatalog("recorded");
const shared = ["memberId", "confidence", "horizon", "tell"] as const;
const priceFields = ["direction", "ticker", "assetClass", "instrument"] as const;
type Field = (typeof shared)[number] | (typeof priceFields)[number] | "stance";

interface Result {
  labelled: LabelledWindow;
  reading?: Reading;
  failed?: string;
  ms: number;
  usd: number;
}

function sameSubject(subject: string, expected: string[]): boolean {
  const symbol = findAsset(subject);
  if (symbol || findAsset(expected[0] ?? "")) return symbol !== undefined && findAsset(expected[0] ?? "") === symbol;
  const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
  return expected.some((alias) => normalize(subject).includes(normalize(alias)));
}

function instrumentOf(belief: Belief | ExpectedBelief): string {
  if (belief.kind !== "price") return "-";
  const subject = "subject" in belief ? belief.subject : belief.subjects[0] ?? "";
  return resolveInstrument({ ...belief, subject, id: "", groupId: "", messageIds: [], quote: "", at: 0 }, instruments)
    ?.symbol ?? "none";
}

function value(field: Field, belief: Belief | ExpectedBelief): string {
  if (field === "instrument") return instrumentOf(belief);
  const raw = (belief as unknown as Record<string, unknown>)[field];
  return raw === null || raw === undefined ? "null" : String(raw);
}

function fieldMatches(field: Field, belief: Belief, expected: ExpectedBelief): boolean {
  if (field === "tell" && belief.tell !== null && expected.tell !== null) {
    const [got, want] = [belief.tell.toLowerCase(), expected.tell.toLowerCase()];
    return got.includes(want) || want.includes(got);
  }
  if (field === "ticker") return value(field, belief).toUpperCase() === value(field, expected).toUpperCase();
  return value(field, belief) === value(field, expected);
}

function fieldsFor(expected: ExpectedBelief): Field[] {
  return expected.kind === "price" ? [...shared, ...priceFields] : [...shared, "stance"];
}

function match(result: Result) {
  const predicted = [...(result.reading?.beliefs ?? [])];
  const pairs: [ExpectedBelief, Belief][] = [];
  const missed: ExpectedBelief[] = [];
  for (const expected of result.labelled.expected) {
    const candidates = predicted.filter((belief) => belief.kind === expected.kind
      && (expected.kind === "event" || (belief.kind === "price" && sameSubject(belief.subject, expected.subjects))));
    const best = candidates.find((belief) => belief.memberId === expected.memberId && belief.messageIds[0] === expected.messageId)
      ?? candidates.find((belief) => belief.memberId === expected.memberId)
      ?? (expected.kind === "price" ? candidates[0] : undefined);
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
        const usd = usdOf(model, reading.usage);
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

function detection(split: string, kind: "price" | "event", results: Result[]): string {
  let truePositives = 0, expectedCount = 0, predictedCount = 0;
  const right = new Map<Field, number>();
  let fullyRight = 0;
  for (const result of results) {
    const { pairs } = match(result);
    const kindPairs = pairs.filter(([expected]) => expected.kind === kind);
    truePositives += kindPairs.length;
    expectedCount += result.labelled.expected.filter((expected) => expected.kind === kind).length;
    predictedCount += result.reading?.beliefs.filter((belief) => belief.kind === kind).length ?? 0;
    for (const [expected, belief] of kindPairs) {
      const fields = fieldsFor(expected);
      for (const field of fields) if (fieldMatches(field, belief, expected)) right.set(field, (right.get(field) ?? 0) + 1);
      if (fields.every((field) => fieldMatches(field, belief, expected))) fullyRight += 1;
    }
  }
  const fields = kind === "price" ? [...shared, ...priceFields] : [...shared, "stance" as const];
  return `| ${split} | ${kind} | ${expectedCount} | ${percent(truePositives, predictedCount)} | ${percent(truePositives, expectedCount)} | `
    + fields.map((field) => `${field} ${percent(right.get(field) ?? 0, truePositives)}`).join(", ")
    + ` | ${percent(fullyRight, truePositives)} |`;
}

function operations(split: string, results: Result[]): string {
  const drops = results.reduce((total, result) => total + (result.reading?.drops.length ?? 0), 0);
  const kept = results.reduce((total, result) => total + (result.reading?.beliefs.length ?? 0), 0);
  const failed = results.filter((result) => result.failed).length;
  const latencies = results.filter((result) => result.reading).map((result) => result.ms).sort((a, b) => a - b);
  const median = latencies.length ? latencies[Math.floor(latencies.length / 2)] ?? 0 : 0;
  const usd = results.reduce((total, result) => total + result.usd, 0);
  return `| ${split} | ${results.length} | ${kept}/${kept + drops} | ${failed} | ${(median / 1000).toFixed(1)}s`
    + ` | $${(usd / Math.max(1, results.length - failed)).toFixed(4)} | $${usd.toFixed(4)} |`;
}

function misreads(results: Result[]): string[] {
  const lines: string[] = [];
  const label = (belief: Belief | ExpectedBelief) => belief.kind === "price"
    ? `price ${"subject" in belief ? belief.subject : belief.subjects[0]} ${belief.direction}`
    : `event stance ${belief.stance}`;
  for (const result of results) {
    const id = `${result.labelled.split}/${result.labelled.id}`;
    if (result.failed) lines.push(`${id}: read failed (${result.failed})`);
    for (const drop of result.reading?.drops ?? []) lines.push(`${id}: dropped ${drop.reason} (message ${drop.messageId ?? "?"})`);
    const { pairs, missed, extra } = match(result);
    for (const expected of missed) lines.push(`${id}: missed ${label(expected)} by ${expected.memberId}`);
    for (const belief of extra) lines.push(`${id}: extra ${label(belief)} by ${belief.memberId} (message ${belief.messageIds[0]})`);
    for (const [expected, belief] of pairs) {
      const wrong = fieldsFor(expected).filter((field) => !fieldMatches(field, belief, expected))
        .map((field) => `${field} ${value(field, belief)} (want ${value(field, expected)})`);
      if (wrong.length) lines.push(`${id}: ${label(belief)}: ${wrong.join(", ")}`);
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
for (const model of models) {
  const results = await runModel(model, windows, spent);
  const splits = ["train", "heldout"] as const;
  console.log(`\n${model} misreads:\n${misreads(results).sort().join("\n") || "none"}`);
  console.log(`\nreasoning effort ${readerConfig.reasoningEffort}; the prompt's examples come from train, so read heldout for accuracy.`);
  console.log("| split | kind | labelled | precision | recall | field accuracy | all fields |");
  console.log("| --- | --- | --- | --- | --- | --- | --- |");
  for (const split of splits) {
    for (const kind of ["price", "event"] as const) {
      console.log(detection(split, kind, results.filter((result) => result.labelled.split === split)));
    }
  }
  console.log("\n| split | windows | quotes valid | failed | median latency | cost per call | cost |");
  console.log("| --- | --- | --- | --- | --- | --- | --- |");
  for (const split of splits) console.log(operations(split, results.filter((result) => result.labelled.split === split)));
}
console.log(`\ntotal spent: $${spent.usd.toFixed(4)}`);
