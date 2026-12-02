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

// The title's asset part must be the instrument's Phoenix name, or carry its symbol as "(SYMBOL)".
function namesInstrument(name: string | undefined, instrument: Instrument): boolean {
  if (name === undefined) return false;
  return name.toLowerCase() === instrument.name?.toLowerCase()
    || name.toUpperCase().includes(`(${instrument.symbol.toUpperCase()})`);
}

export function parseEvent(
  market: EventMarket, instrument: Instrument,
): { direction: Direction; kind: EventKind; strike: string } | undefined {
  const thresholdStrike = strikePattern.exec(market.title)?.[1];
  if (thresholdStrike) {
    for (const { template, close } of thresholds) {
      const match = template.exec(market.eventTitle);
      if (match && namesInstrument(match[1], instrument)) {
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
  if (hitStrike && hits.some((template) => namesInstrument(template.exec(market.eventTitle)?.[1], instrument))) {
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

// Band, spread and fill checks on one outcome's quotes and asks, then the estimated fill for the deposit.
function fill(market: EventMarket, outcome: Outcome) {
  const {
    deposit, feeBps, feeRounding, minPrice, maxPrice, maxSpread, maxSlippage, contractScale, payoutPerContract,
  } = config.event;
  const buy = sidePrice(market, outcome);
  const sell = outcome === "yes" ? market.sellYesPriceUsd : market.sellNoPriceUsd;
  if (buy === null || buy < minPrice || buy > maxPrice || sell === null || buy - sell > maxSpread) return null;
  const asks = [...outcome === "yes" ? market.yesAsks : market.noAsks]
    .sort((a, b) => a.price < b.price ? -1 : a.price > b.price ? 1 : 0);
  const bestAsk = asks[0]?.price;
  if (bestAsk === undefined || bestAsk < minPrice || bestAsk > maxPrice) return null;
  const maxAsk = (buy < bestAsk ? buy : bestAsk) + maxSlippage;

  // Bound the unrounded fee at the best ask and reserve one cent for rounding the estimate.
  const feeDenominator = BPS * MICRO_PER_USD;
  const premium = (deposit - feeRounding) * feeDenominator
    / (feeDenominator + feeBps * (MICRO_PER_USD - bestAsk));
  // Price times micro-contracts retains sub-micro-USD precision while walking the book.
  let remaining = premium * contractScale;
  let estimatedContractsMicro = 0n;
  for (const ask of asks) {
    if (ask.price > maxAsk) return null;
    const cost = ask.price * ask.contractsMicro;
    if (cost >= remaining) {
      estimatedContractsMicro += remaining / ask.price;
      remaining %= ask.price; // Residual smaller than one micro-contract.
      const spent = premium * contractScale - remaining;
      const averagePrice = divideUp(spent, estimatedContractsMicro);
      if (averagePrice < minPrice || averagePrice > maxPrice) return null;
      const estimatedPayout = estimatedContractsMicro * payoutPerContract / contractScale;
      return { deposit, averagePrice, estimatedContractsMicro, estimatedPayout };
    }
    remaining -= cost;
    estimatedContractsMicro += ask.contractsMicro;
  }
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
    ...filled,
    closesAt: market.closesAt,
    reason: `pays about ${formatMoney(filled.estimatedPayout)} if ${outcome} by ${renderDate(market.closesAt)}`,
  };
}

export function inWindow(market: EventMarket, window: { min: number; max: number }, now: number): boolean {
  const untilClose = market.closesAt - now;
  return isOpenEvent(market, now) && untilClose > window.min && untilClose <= window.max;
}

export function bySidePrice<T extends { market: EventMarket; price: bigint }>(a: T, b: T): number {
  const target = config.event.targetPrice;
  const distanceA = abs(a.price - target);
  const distanceB = abs(b.price - target);
  if (distanceA !== distanceB) return distanceA < distanceB ? -1 : 1;
  if (a.market.closesAt !== b.market.closesAt) return a.market.closesAt > b.market.closesAt ? -1 : 1;
  if (a.market.volume !== b.market.volume) return a.market.volume > b.market.volume ? -1 : 1;
  return a.market.marketId < b.market.marketId ? -1 : a.market.marketId > b.market.marketId ? 1 : 0;
}

export function matchEvent(
  events: readonly EventMarket[], instrument: Instrument, direction: Direction, horizon: Horizon, now: number,
): EventLeg | null {
  const candidates = events.flatMap((market) => {
    const price = market.buyYesPriceUsd;
    return inWindow(market, config.horizons[horizon], now) && price !== null
      && parseEvent(market, instrument)?.direction === direction ? [{ market, price }] : [];
  }).sort(bySidePrice);

  for (const { market } of candidates) {
    const leg = quoteEvent(market, instrument);
    if (leg) return leg;
  }
  return null;
}
