// Runs retrieval, the market reader (real API) and the code decision on labelled event beliefs against the
// recorded catalog, and reports exact-pick accuracy, every false match, coverage and cost.
// Usage: npm run eval:markets -w server
import { readFileSync } from "node:fs";
import { z } from "zod";
import { decideOffer, retrieveMarkets } from "../../src/basket/index.ts";
import type { EventBelief } from "../../src/basket/index.ts";
import { usdOf } from "../../src/reader/cost.ts";
import { readerConfig } from "../../src/reader/config.ts";
import { readMarkets } from "../../src/reader/markets.ts";
import { modelBelief } from "../../src/reader/types.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { now } from "../fixtures/load.ts";

const maxSpendUsd = 1;
const concurrency = 4;

export const labelledBeliefs = z.object({
  beliefs: z.array(z.object({
    id: z.string(),
    covers: z.string(),
    claim: z.string(),
    stance: z.enum(["yes", "no"]),
    topics: z.array(z.string()).min(1).max(6),
    horizon: modelBelief.shape.horizon,
    expect: z.object({ marketId: z.string(), outcome: z.enum(["yes", "no"]) }).nullable(),
  })),
}).parse(JSON.parse(readFileSync(new URL("beliefs.json", import.meta.url), "utf8"))).beliefs;

if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set");
const catalog = recordedCatalog().forTime(now);
const spent = { usd: 0, calls: 0 };
const rows: { id: string; expected: string; picked: string; exact: string[]; note: string }[] = [];
const label = (pick: { marketId: string; outcome: string } | null) => pick ? `${pick.marketId} ${pick.outcome}` : "none";

const queue = [...labelledBeliefs];
await Promise.all(Array.from({ length: concurrency }, async () => {
  for (let item = queue.shift(); item; item = queue.shift()) {
    const belief: EventBelief = {
      kind: "event", id: item.id, groupId: "eval", memberId: "eval", messageIds: ["1"], quote: item.claim,
      claim: item.claim, stance: item.stance, topics: item.topics, horizon: item.horizon, confidence: "high", tell: null,
      at: now,
    };
    const candidates = retrieveMarkets(belief, catalog.events, now);
    let relations: Awaited<ReturnType<typeof readMarkets>>["relations"] = [];
    let note = candidates.length ? `${candidates.length} candidates` : "no candidates, no call";
    if (candidates.length && spent.usd > maxSpendUsd) note = "skipped: spend cap";
    else if (candidates.length) {
      try {
        const reading = await readMarkets(belief, candidates, now);
        spent.usd += usdOf(readerConfig.model, reading.usage);
        spent.calls += 1;
        relations = reading.relations;
        if (reading.dropped) note += `, ${reading.dropped} relations dropped`;
      } catch (error) {
        note = `read failed: ${error instanceof Error ? error.message : "error"}`;
      }
    }
    const decision = decideOffer(belief, { id: "eval", name: "eval" }, [], catalog, now, relations);
    const leg = decision.kind === "offer" ? decision.basket.legs[0] : undefined;
    const picked = leg?.kind === "event" ? { marketId: leg.marketId, outcome: leg.outcome } : null;
    const exact = relations.filter(({ relation }) => relation === "yes_if_true" || relation === "no_if_true")
      .map(({ marketId, relation }) => `${marketId} ${relation}`);
    rows.push({ id: item.id, expected: label(item.expect), picked: label(picked), exact, note });
  }
}));

rows.sort((a, b) => labelledBeliefs.findIndex(({ id }) => id === a.id) - labelledBeliefs.findIndex(({ id }) => id === b.id));
const right = rows.filter((row) => row.picked === row.expected).length;
const falseMatches = rows.filter((row) => row.picked !== "none" && row.picked !== row.expected);
const withMarket = rows.filter((row) => row.expected !== "none");
console.log("| belief | expected | picked | model's exact relations | note |");
console.log("| --- | --- | --- | --- | --- |");
for (const row of rows) {
  console.log(`| ${row.id} | ${row.expected} | ${row.picked} | ${row.exact.join(", ") || "none"} | ${row.note} |`);
}
console.log(`\nexact-pick accuracy: ${right}/${rows.length}`);
console.log(`false matches: ${falseMatches.length}${falseMatches.map((row) => `\n  ${row.id}: picked ${row.picked}, expected ${row.expected}`).join("")}`);
console.log(`coverage: ${withMarket.filter((row) => row.picked === row.expected).length}/${withMarket.length} beliefs with a market got it`);
console.log(`model calls: ${spent.calls}, cost per call $${(spent.usd / Math.max(1, spent.calls)).toFixed(4)}, total $${spent.usd.toFixed(4)}`);
