// Runs the receipt reader and the split intent reader against the real API on the synthetic receipts and the
// labelled chat windows, and reports per split: outcomes, field accuracy, latency and cost.
// Usage: npm run eval:split -w server -- [model]
import type { ResponseUsage } from "openai/resources/responses/responses";
import { splitConfig } from "../../src/split/config.ts";
import { readSplitIntent } from "../../src/split/intent.ts";
import { readReceipt, toReceipt } from "../../src/split/receipt.ts";
import type { IntentReading } from "../../src/split/intent.ts";
import type { ReceiptReading } from "../../src/split/receipt.ts";
import type { Receipt } from "../../src/split/types.ts";
import { intentFields, loadIntents } from "./intents.ts";
import type { LabelledIntent } from "./intents.ts";
import { receipts, renderReceipt, truth } from "./receipts.ts";
import type { SyntheticReceipt } from "./receipts.ts";

// USD per 1M tokens, standard tier, short context, from developers.openai.com/api/docs/pricing on 2 Dec 2026.
const prices: Record<string, { input: number; cached: number; output: number }> = {
  "gpt-6.2-sol": { input: 2, cached: 0.1, output: 10 },
  "gpt-5.4-mini": { input: 0.75, cached: 0.075, output: 4.5 },
  "gpt-5.6-luna": { input: 0.2, cached: 0.02, output: 1.2 },
};
const maxSpendUsd = 0.9;
const concurrency = 4;
const splits = ["train", "heldout"] as const;

const model = process.argv[2] ?? splitConfig.model;
const price = prices[model];
if (!price) throw new Error(`No price for ${model}`);
if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set");
const spent = { usd: 0 };

function costOf(usage: ResponseUsage | null): number {
  if (!usage || !price) return 0;
  const cached = usage.input_tokens_details.cached_tokens;
  return ((usage.input_tokens - cached) * price.input + cached * price.cached + usage.output_tokens * price.output) / 1_000_000;
}

interface Run<T, R> { item: T; reading?: R; failed?: string; ms: number; usd: number }

async function runAll<T, R extends { usage: ResponseUsage | null }>(items: T[], read: (item: T) => Promise<R>): Promise<Run<T, R>[]> {
  const queue = [...items];
  const runs: Run<T, R>[] = [];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      if (spent.usd > maxSpendUsd) {
        runs.push({ item, failed: "spend cap", ms: 0, usd: 0 });
        continue;
      }
      const start = performance.now();
      try {
        const reading = await read(item);
        const usd = costOf(reading.usage);
        spent.usd += usd;
        runs.push({ item, reading, ms: performance.now() - start, usd });
      } catch (error) {
        runs.push({ item, failed: error instanceof Error ? error.message : "error", ms: performance.now() - start, usd: 0 });
      }
    }
  }));
  return runs;
}

const percent = (part: number, whole: number) => (whole === 0 ? "–" : `${Math.round((100 * part) / whole)}% (${part}/${whole})`);
const median = (runs: Run<unknown, unknown>[]) => {
  const times = runs.filter((run) => run.reading).map((run) => run.ms).sort((a, b) => a - b);
  return `${((times[Math.floor(times.length / 2)] ?? 0) / 1000).toFixed(1)}s`;
};
const perCall = (runs: Run<unknown, unknown>[]) =>
  `$${(runs.reduce((sum, run) => sum + run.usd, 0) / Math.max(1, runs.filter((run) => run.reading).length)).toFixed(4)}`;

// Receipts.
const receiptFields = ["merchant", "items", "labels", "subtotal", "tax", "tip", "fees", "total"] as const;
const normalize = (text: string | null) => (text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

function receiptMatches(got: Receipt, want: Receipt): Record<(typeof receiptFields)[number], boolean> {
  return {
    merchant: normalize(got.merchant) === normalize(want.merchant),
    items: got.items.length === want.items.length
      && got.items.every((item, index) => item.amount === want.items[index]?.amount && item.quantity === want.items[index]?.quantity),
    labels: got.items.length === want.items.length && got.items.every((item, index) => {
      const [a, b] = [normalize(item.label), normalize(want.items[index]?.label ?? "")];
      return a.includes(b) || b.includes(a);
    }),
    subtotal: got.subtotal === want.subtotal,
    tax: got.tax === want.tax,
    tip: got.tip === want.tip,
    fees: got.fees === want.fees,
    total: got.total === want.total,
  };
}

const receiptRuns = await runAll<SyntheticReceipt, ReceiptReading>(receipts, (receipt) =>
  readReceipt({ data: renderReceipt(receipt), mimeType: "image/png" }, { model }));
const receiptRows: string[] = [];
const receiptNotes: string[] = [];
for (const split of splits) {
  const runs = receiptRuns.filter((run) => run.item.split === split);
  let shouldAccept = 0, accepted = 0, shouldReject = 0, rejected = 0, wrongAccepts = 0, failed = 0, compared = 0;
  const right = Object.fromEntries(receiptFields.map((field) => [field, 0])) as Record<(typeof receiptFields)[number], number>;
  for (const run of runs) {
    const { item } = run;
    if (run.failed) {
      failed += 1;
      receiptNotes.push(`${split}/${item.id}: read failed (${run.failed})`);
      continue;
    }
    const want = toReceipt(truth(item));
    const got = run.reading;
    if (!got) continue;
    if (item.expect === "accept") shouldAccept += 1;
    if (item.expect === "reject") shouldReject += 1;
    if ("rejection" in got) {
      if (item.expect === "reject") rejected += 1;
      receiptNotes.push(`${split}/${item.id}: rejected ${got.rejection} (expected ${item.expect})`);
      continue;
    }
    if (item.expect === "accept") accepted += 1;
    if (!("receipt" in want)) {
      wrongAccepts += 1;
      receiptNotes.push(`${split}/${item.id}: accepted a receipt that doesn't add up`);
      continue;
    }
    const matches = receiptMatches(got.receipt, want.receipt);
    compared += 1;
    for (const field of receiptFields) if (matches[field]) right[field] += 1;
    if (!matches.items || !matches.total) wrongAccepts += 1;
    const wrong = receiptFields.filter((field) => !matches[field]);
    if (wrong.length) receiptNotes.push(`${split}/${item.id}: wrong ${wrong.join(", ")}`);
  }
  receiptRows.push(`| ${split} | ${runs.length} | ${percent(accepted, shouldAccept)} | ${percent(rejected, shouldReject)} | ${wrongAccepts} | `
    + receiptFields.map((field) => percent(right[field], compared)).join(" | ")
    + ` | ${failed} | ${median(runs)} | ${perCall(runs)} |`);
}

// Chat intents.
const intentRuns = await runAll<LabelledIntent, IntentReading>(loadIntents(), (labelled) =>
  readSplitIntent(labelled.window, labelled.openSplit, labelled.names, { model }));
const intentRows: string[] = [];
const intentNotes: string[] = [];
for (const split of splits) {
  const runs = intentRuns.filter((run) => run.item.split === split);
  let kindRight = 0, allRight = 0, actionable = 0, falseActions = 0, noneExpected = 0, rejections = 0, failed = 0;
  for (const run of runs) {
    const { item } = run;
    const id = `${split}/${item.id}`;
    if (item.expected.kind === "none") noneExpected += 1;
    if (run.failed || !run.reading) {
      failed += 1;
      intentNotes.push(`${id}: read failed (${run.failed})`);
      continue;
    }
    const got = "intent" in run.reading ? run.reading.intent : { kind: "none" as const };
    if ("rejection" in run.reading) {
      rejections += 1;
      intentNotes.push(`${id}: rejected ${run.reading.rejection} (expected ${item.expected.kind})`);
    }
    if (got.kind !== "none") actionable += 1;
    if (got.kind !== "none" && item.expected.kind === "none") falseActions += 1;
    if (got.kind !== item.expected.kind) {
      if (!("rejection" in run.reading)) intentNotes.push(`${id}: kind ${got.kind} (want ${item.expected.kind})`);
      continue;
    }
    kindRight += 1;
    const [gotFields, wantFields] = [intentFields(got), intentFields(item.expected)];
    const wrong = Object.keys(wantFields).filter((field) => gotFields[field] !== wantFields[field]);
    if (wrong.length === 0) allRight += 1;
    else intentNotes.push(`${id}: ${wrong.map((field) => `${field} ${gotFields[field]} (want ${wantFields[field]})`).join(", ")}`);
  }
  intentRows.push(`| ${split} | ${runs.length} | ${percent(kindRight, runs.length)} | ${percent(allRight, runs.length)} | `
    + `${percent(actionable - falseActions, actionable)} | ${falseActions}/${noneExpected} | ${rejections} | ${failed} | ${median(runs)} | ${perCall(runs)} |`);
}

console.log(`model ${model}, reasoning effort ${splitConfig.reasoningEffort}. The intent prompt's examples come from train, so read heldout for accuracy; the receipt prompt has none.`);
console.log(`\nreceipt notes:\n${receiptNotes.sort().join("\n") || "none"}`);
console.log("\n| split | receipts | accepted (should accept) | rejected (should reject) | wrong accepts | "
  + receiptFields.join(" | ") + " | failed | median latency | cost per call |");
console.log(`| ${Array(receiptFields.length + 8).fill("---").join(" | ")} |`);
console.log(receiptRows.join("\n"));
console.log(`\nintent notes:\n${intentNotes.sort().join("\n") || "none"}`);
console.log("\n| split | windows | kind right | all fields right | precision (acted on, should have) | false actions / none windows | rejected by code | failed | median latency | cost per call |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
console.log(intentRows.join("\n"));
console.log(`\ntotal spent: $${spent.usd.toFixed(4)}`);
