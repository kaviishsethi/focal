import { createHash } from "node:crypto";
import { BPS, config, MICRO_PER_USD } from "./config.ts";
import { abs, divideUp, formatMoney } from "./money.ts";
import { renderClaimDescription, renderDate, renderEventDescription } from "./render.ts";
import type {
  Direction, EventKind, EventLeg, EventMarket, Horizon, Instrument, Outcome,
} from "./types.ts";

const month = "(?:January|February|March|April|May|June|July|August|September|October|November|December)";
const day = `${month} (?:[1-9]|[12]\\d|3[01])`;
const strikePattern = /^\$?((?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?)$/;
// The bare "above" template comes last: its asset part would otherwise swallow "... closes".
const thresholds = [
  { template: new RegExp(`^Will (.+) close (above|below) ___ end of ${month}\\?$`, "i"), close: true },
  { template: new RegExp(`^(.+) closes (above|below) ___ on ${day}\\?$`, "i"), close: true },
  { template: new RegExp(`^Will (.+) finish week of ${day} (above|below)___\\?$`, "i"), close: true },
  { template: new RegExp(`^(.+) (above|below) ___ on ${day}\\?$`, "i"), close: false },
];
const hits = [
  new RegExp(`^What price will (.+) hit (?:in (?:${month}|\\d{4})|on ${day}|${day}-${day})\\??$`, "i"),
  new RegExp(`^What will (.+) hit (?:in ${month} \\d{4}|Week of ${day} \\d{4})\\??$`, "i"),
];

const listedSymbol = /^(.*?)\s*\(([^()]+)\)$/;
const corporateSuffixes = /(?:,?\s+(?:Inc\.?|plc|Corp\.?|Corporation|Holdings|Ltd\.?))+$/i;
// Jupiter's documented event categories (prediction_events-and-markets.md), plus "finance", which the recorded catalog uses.
const venueCategories = new Set(["crypto", "sports", "politics", "esports", "culture", "economics", "tech", "finance"]);
const bareName = (name: string) => name.trim().replace(corporateSuffixes, "").trim().toLowerCase();

// The title's asset part, without a trailing "(SYMBOL)", must be the instrument's Phoenix name once both drop corporate
// suffixes, and the event's known category must fit the instrument's class: a symbol alone could name a different asset
// (BP plc).
function namesInstrument(assetPart: string | undefined, instrument: Instrument, category: string | null): boolean {
  const venueCategory = category?.trim().toLowerCase();
  if (assetPart === undefined || instrument.name === null || !venueCategory || !venueCategories.has(venueCategory)) {
    return false;
  }
  if ((venueCategory === "crypto") !== (instrument.assetClass === "crypto")) return false;
  let name = assetPart.trim();
  const listed = listedSymbol.exec(name);
  if (listed) {
    const symbol = listed[2]?.trim().toUpperCase();
    const symbols = [instrument.symbol, instrument.symbol.replace(/^k(?=[A-Z])/, "")].map((s) => s.toUpperCase());
    if (symbol === undefined || !symbols.includes(symbol)) return false;
    name = listed[1] ?? "";
  }
  return bareName(name) === bareName(instrument.name);
}

export function rulesHash({ rulesPrimary, rulesSecondary }: EventMarket): string {
  return createHash("sha256").update(JSON.stringify([rulesPrimary, rulesSecondary])).digest("hex");
}

export function parseEvent(
  market: EventMarket, instrument: Instrument,
): { direction: Direction; kind: EventKind; strike: string } | undefined {
  const thresholdStrike = strikePattern.exec(market.title)?.[1];
  if (thresholdStrike) {
    for (const { template, close } of thresholds) {
      const match = template.exec(market.eventTitle);
      if (match && namesInstrument(match[1], instrument, market.category)) {
        const threshold = match[2]?.toLowerCase() === "above" ? "above" : "below";
        return {
          direction: threshold === "above" ? "up" : "down",
          kind: close ? `close_${threshold}` : threshold,
          strike: `$${thresholdStrike}`,
        };
      }
    }
  }

  const hit = /^([↑↓]) (.+)$/.exec(market.title);
  const hitStrike = hit?.[2] && strikePattern.exec(hit[2])?.[1];
  const hitAsset = hits.map((template) => template.exec(market.eventTitle)?.[1]).find((name) => name !== undefined);
  if (hitStrike && namesInstrument(hitAsset, instrument, market.category)) {
    const direction = hit[1] === "↑" ? "up" : "down";
    return { direction, kind: `hit_${direction}`, strike: `$${hitStrike}` };
  }
}

export function isOpenEvent(market: EventMarket, now: number): boolean {
  return market.status === "open" && market.closesAt > now;
}

export function sidePrice(market: EventMarket, outcome: Outcome): bigint | null {
  return outcome === "yes" ? market.buyYesPriceUsd : market.buyNoPriceUsd;
}

// Jupiter's fee for one fill: ceil_to_cent(0.07 × contracts × p × (1 − p)).
function fillFee(price: bigint, contractsMicro: bigint): bigint {
  const { feeBps, feeRounding, contractScale } = config.event;
  const exact = feeBps * contractsMicro * price * (MICRO_PER_USD - price);
  return divideUp(exact, BPS * contractScale * MICRO_PER_USD * feeRounding) * feeRounding;
}

// Band, spread and fill checks on one outcome's quotes and asks, then the estimated fill for the deposit.
// Each consumed ask level is its own fill: its cost plus its own rounded-up fee must fit what's left of the deposit.
function fill(market: EventMarket, outcome: Outcome) {
  const {
    deposit, minPrice, maxPrice, maxSpread, maxSlippage, contractScale, contractIncrementMicro: increment,
    payoutPerContract,
  } = config.event;
  const buy = sidePrice(market, outcome);
  const sell = outcome === "yes" ? market.sellYesPriceUsd : market.sellNoPriceUsd;
  if (buy === null || buy < minPrice || buy > maxPrice || sell === null || sell > buy || buy - sell > maxSpread) {
    return null;
  }
  const asks = [...outcome === "yes" ? market.yesAsks : market.noAsks]
    .sort((a, b) => a.price < b.price ? -1 : a.price > b.price ? 1 : 0);
  const bestAsk = asks[0]?.price;
  if (bestAsk === undefined || bestAsk < minPrice || bestAsk > maxPrice) return null;
  const maxAsk = (buy < bestAsk ? buy : bestAsk) + maxSlippage;

  // Price times micro-contracts keeps the cost of fractional contracts exact.
  let remaining = deposit * contractScale;
  let cost = 0n;
  let estimatedContractsMicro = 0n;
  for (const { price, contractsMicro } of asks) {
    if (price > maxAsk) return null;
    const spend = (steps: bigint) =>
      price * steps * increment + fillFee(price, steps * increment) * contractScale;
    const available = contractsMicro / increment;
    let steps = available;
    if (spend(steps) > remaining) {
      let high = steps;
      steps = 0n;
      while (high - steps > 1n) {
        const middle = (steps + high) / 2n;
        if (spend(middle) <= remaining) steps = middle;
        else high = middle;
      }
    }
    remaining -= spend(steps);
    cost += price * steps * increment;
    estimatedContractsMicro += steps * increment;
    // Done once a level is only partly taken, or the deposit is used up exactly at the end of one.
    if (steps < available || remaining === 0n) {
      if (estimatedContractsMicro === 0n) return null;
      const averagePrice = divideUp(cost, estimatedContractsMicro);
      if (averagePrice < minPrice || averagePrice > maxPrice) return null;
      const estimatedPayout = estimatedContractsMicro * payoutPerContract / contractScale;
      return { deposit, averagePrice, estimatedContractsMicro, estimatedPayout };
    }
  }
  // The book ran out before the deposit was spent.
  return null;
}

export function quoteEvent(market: EventMarket, instrument: Instrument): EventLeg | null {
  const parsed = parseEvent(market, instrument);
  const filled = parsed && fill(market, "yes");
  if (!parsed || !filled) return null;
  const { symbol } = instrument;
  const { kind: condition, strike } = parsed;
  const description = renderEventDescription(symbol, condition, strike, market.closesAt);
  const reasonClause = condition === "above" || condition === "below"
    ? description.replace(`${symbol} `, `${symbol} is `)
    : description;
  return {
    kind: "event",
    condition,
    marketId: market.marketId,
    eventId: market.eventId,
    eventTitle: market.eventTitle,
    title: market.title,
    strike,
    description,
    outcome: "yes",
    rulesHash: rulesHash(market),
    ...filled,
    closesAt: market.closesAt,
    reason: `pays about ${formatMoney(filled.estimatedPayout)} if ${reasonClause.toLowerCase()}`,
  };
}

export function quoteClaim(market: EventMarket, outcome: Outcome): EventLeg | null {
  const filled = fill(market, outcome);
  if (!filled) return null;
  return {
    kind: "event",
    condition: null,
    marketId: market.marketId,
    eventId: market.eventId,
    eventTitle: market.eventTitle,
    title: market.title,
    strike: null,
    description: renderClaimDescription(market.eventTitle, market.title),
    outcome,
    rulesHash: rulesHash(market),
    ...filled,
    closesAt: market.closesAt,
    reason: `pays about ${formatMoney(filled.estimatedPayout)} if ${outcome} by ${renderDate(market.closesAt)}`,
  };
}

export function inWindow(market: EventMarket, window: { min: number; max: number }, now: number): boolean {
  const untilClose = market.closesAt - now;
  return isOpenEvent(market, now) && untilClose > window.min && untilClose <= window.max;
}

export function bySidePrice(
  a: { market: EventMarket; price: bigint | null }, b: { market: EventMarket; price: bigint | null },
): number {
  const target = config.event.targetPrice;
  if (a.price !== null && b.price !== null) {
    const distanceA = abs(a.price - target);
    const distanceB = abs(b.price - target);
    if (distanceA !== distanceB) return distanceA < distanceB ? -1 : 1;
  } else if (a.price !== b.price) {
    return a.price === null ? 1 : -1;
  }
  if (a.market.closesAt !== b.market.closesAt) return a.market.closesAt > b.market.closesAt ? -1 : 1;
  if (a.market.volume !== b.market.volume) return a.market.volume > b.market.volume ? -1 : 1;
  return a.market.marketId < b.market.marketId ? -1 : a.market.marketId > b.market.marketId ? 1 : 0;
}

export function rankPriceMarkets(
  events: readonly EventMarket[], instrument: Instrument, direction: Direction, horizon: Horizon, now: number,
): EventMarket[] {
  return events.flatMap((market) => {
    const price = market.buyYesPriceUsd;
    return inWindow(market, config.horizons[horizon], now) && price !== null
      && parseEvent(market, instrument)?.direction === direction ? [{ market, price }] : [];
  }).sort(bySidePrice).map(({ market }) => market);
}

export function matchEvent(
  events: readonly EventMarket[], instrument: Instrument, direction: Direction, horizon: Horizon, now: number,
): EventLeg | null {
  for (const market of rankPriceMarkets(events, instrument, direction, horizon, now)) {
    const leg = quoteEvent(market, instrument);
    if (leg) return leg;
  }
  return null;
}
