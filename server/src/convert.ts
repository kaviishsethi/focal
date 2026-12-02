// Turns chat text into beliefs, instruments and the offer Bluff would post, against the recorded catalog.
// Usage: npm run convert -w server -- "<text>"   (several messages: one "name: text" per line)
import { decideOffer, formatMoney, renderDate, resolveInstrument, retrieveMarkets } from "./basket/index.ts";
import type { Catalog, EventBelief, Leg, MarketRelation, PriceBelief } from "./basket/index.ts";
import { claimWindow } from "./basket/claims.ts";
import { config } from "./basket/config.ts";
import { budgetOf } from "./basket/basket.ts";
import { inWindow, matchEvent, quoteClaim, sidePrice } from "./basket/event.ts";
import { isEligiblePerp, sizePerp } from "./basket/perp.ts";
import { recordedCatalog } from "./bot/catalog.ts";
import { dareLine, offerCard } from "./bot/voice.ts";
import { usdOf } from "./reader/cost.ts";
import { readerConfig } from "./reader/config.ts";
import { readMarkets } from "./reader/markets.ts";
import { readWindow } from "./reader/reader.ts";
import type { ChatMessage } from "./reader/types.ts";
import { now } from "../test/fixtures/load.ts";

const text = process.argv.slice(2).join(" ").trim();
if (!text) throw new Error('Usage: npm run convert -w server -- "<text>"');
if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set");

const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
const names = new Map<string, string>();
const messages: ChatMessage[] = lines.map((line, index) => {
  const named = /^([\p{L}\p{N}_ .-]{1,32}):\s+(.+)$/u.exec(line);
  const name = lines.length > 1 && named?.[1] ? named[1].trim() : "you";
  const memberId = names.get(name) ?? String(1001 + names.size);
  names.set(name, memberId);
  return {
    messageId: String(index + 1),
    memberId,
    memberName: name,
    text: lines.length > 1 && named?.[2] ? named[2] : line,
    at: now - (lines.length - 1 - index) * 60_000,
  };
});

const catalog: Catalog = recordedCatalog().forTime(now);
const price = (micro: bigint | null) => micro === null ? "none" : formatMoney(micro);
const days = (ms: number) => `${(ms / 86_400_000).toFixed(1)}d`;
let usd = 0;

console.log("recorded prices: phoenix marks for BTC, GOLD, SOL, NVDA, TSLA and AAPL only; jupiter quotes from the");
console.log("2 dec crawl, with constructed depth at quoted prices. clock fixed at the recording, 2026-12-02 01:00 utc.");

const reading = await readWindow({ groupId: "convert", messages }, now);
usd += usdOf(readerConfig.model, reading.usage);
for (const drop of reading.drops) console.log(`reader output dropped: ${drop.reason} (message ${drop.messageId ?? "?"})`);
if (reading.beliefs.length === 0) console.log("no beliefs.");

function describeLeg(leg: Leg): string {
  if (leg.kind === "perp") {
    return `${leg.side} ${leg.symbol} perp: mark ${formatMoney(leg.mark)}, limit ${formatMoney(leg.priceLimit)}, `
      + `${leg.numBaseLots} lots, collateral ${formatMoney(leg.collateral)}`;
  }
  return `${leg.outcome} on ${leg.marketId} "${leg.description}": average fill ${formatMoney(leg.averagePrice)}, `
    + `closes ${renderDate(leg.closesAt)}; passed window, band, spread and fill; ${leg.reason}`;
}

function explainPrice(belief: PriceBelief): void {
  console.log(`  price: subject "${belief.subject}", ticker ${belief.ticker ?? "none"}, class ${belief.assetClass}, `
    + `${belief.direction}`);
  const instrument = resolveInstrument(belief, catalog.instruments);
  if (!instrument) {
    console.log("  resolution: no single Phoenix instrument of that class");
    return;
  }
  const perp = catalog.perps.find((market) => market.symbol === instrument.symbol);
  const perpState = !perp ? "no usable perp spec" : perp.mark === null ? "unpriced (no recorded mark)"
    : `${perp.marketStatus}, mark ${price(perp.mark)}`;
  console.log(`  resolution: ${instrument.symbol} (${instrument.name ?? "no name"}, ${instrument.assetClass}); perp ${perpState}`);
  const budget = budgetOf(belief, { id: belief.memberId, name: "" });
  const event = matchEvent(catalog.events, instrument, belief.direction, belief.horizon, now);
  const sized = perp && isEligiblePerp(perp) ? sizePerp(perp, belief.direction, budget) : null;
  console.log(`  budget ${formatMoney(budget)}; perp alone at this budget: ${sized ? `${sized.numBaseLots} lots, `
    + `${formatMoney(sized.collateral)}` : perp && isEligiblePerp(perp) ? "under one lot" : "none"}`);
  console.log(`  price template: ${event ? `yes on ${event.marketId} "${event.description}", average fill `
    + `${formatMoney(event.averagePrice)}, passed window, band, spread and fill; needs ${formatMoney(event.deposit)}`
    : "no market passed"}`);
}

async function explainEvent(belief: EventBelief): Promise<MarketRelation[]> {
  console.log(`  event: stance ${belief.stance}; claim and topics are internal: "${belief.claim}" [${belief.topics.join(", ")}]`);
  const candidates = retrieveMarkets(belief, catalog.events, now);
  if (candidates.length === 0) {
    console.log("  retrieval: no open market shares a word with the claim, so no model call");
    return [];
  }
  let read: Awaited<ReturnType<typeof readMarkets>>;
  try {
    read = await readMarkets(belief, candidates, now);
  } catch (error) {
    console.log(`  market read failed (${error instanceof Error ? error.message : "error"}), so no leg`);
    return [];
  }
  usd += usdOf(readerConfig.model, read.usage);
  const window = claimWindow(belief);
  console.log(`  retrieval: ${candidates.length} candidates; window ${days(window.min)} to ${days(window.max)}`);
  for (const market of candidates) {
    const relation = read.relations.find((item) => item.marketId === market.marketId)?.relation ?? "none returned";
    let checks = "";
    if (relation === "yes_if_true" || relation === "no_if_true") {
      const outcome = (relation === "yes_if_true") === (belief.stance === "yes") ? "yes" : "no";
      const buy = sidePrice(market, outcome);
      const failed = !inWindow(market, window, now) ? "outside the window"
        : buy === null || buy < config.event.minPrice || buy > config.event.maxPrice ? "side price outside the band"
          : !quoteClaim(market, outcome) ? "spread or fill" : "";
      checks = ` -> ${outcome} at ${price(buy)}, closes ${renderDate(market.closesAt)}`
        + (failed ? `, fails ${failed}` : ", passes window, band, spread and fill");
    }
    console.log(`    ${relation.padEnd(12)} ${market.marketId}  ${market.eventTitle} — ${market.title}${checks}`);
  }
  return read.relations;
}

for (const belief of reading.beliefs) {
  const source = messages.find((message) => message.messageId === belief.messageIds[0]);
  console.log(`\nbelief from ${source?.memberName ?? belief.memberId}: "${belief.quote}"`);
  console.log(`  ${belief.horizon}, ${belief.confidence}, tell ${belief.tell === null ? "none" : `"${belief.tell}"`}`);
  let relations: MarketRelation[] = [];
  if (belief.kind === "price") explainPrice(belief);
  else relations = await explainEvent(belief);

  const member = { id: belief.memberId, name: source?.memberName ?? "" };
  const decision = decideOffer(belief, member, [], catalog, now, relations);
  if (decision.kind === "none") {
    console.log(`  decision: no offer (${decision.reason})`);
    continue;
  }
  const { basket, text: offer } = decision;
  console.log(`  decision: offer, budget ${formatMoney(basket.budget)}, max loss ${formatMoney(basket.maxLoss)}`);
  for (const leg of basket.legs) console.log(`    ${describeLeg(leg)}`);
  console.log("  chat:");
  for (const line of [dareLine(belief.messageIds[0] ?? "1"), ...offer.chatLines]) console.log(`    ${line}`);
  console.log("  card (telegram html):");
  for (const line of (offerCard(offer) ?? "card too long").split("\n")) console.log(`    ${line}`);
  console.log(`    [${offer.card.buttonLabel}]`);
}
console.log(`\ncost: $${usd.toFixed(4)}`);
