import { createHash } from "node:crypto";
import { assets, BPS, config, MICRO_PER_USD } from "./config.ts";
import { abs, decimalToMicro, divideUp, formatMoney } from "./money.ts";
import { renderClaimDescription, renderDate, renderEventCondition, renderEventDescription } from "./render.ts";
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
  new RegExp(`^What price will (.+) hit (?:in (?:${month}|\\d{4})|on ${day}|${day}-(?:${day}|(?:[1-9]|[12]\\d|3[01])))\\??$`, "i"),
  new RegExp(`^What will (.+) hit(?:__)? (?:in ${month} \\d{4}|Week of ${day} \\d{4}|by end of ${month}(?: \\d{4})?)\\??$`, "i"),
];

const listedSymbol = /^(.*?)\s*\(([^()]+)\)$/;
const corporateSuffixes = /(?:\.com)?(?:,?\s+(?:Inc\.?|plc|Corp\.?|Corporation|Holdings|Ltd\.?|Platforms|Global|Markets|Technology|Group|Company))+$/i;
// Jupiter's documented event categories (prediction_events-and-markets.md), plus "finance", which the recorded catalog uses.
const venueCategories = new Set(["crypto", "sports", "politics", "esports", "culture", "economics", "tech", "finance"]);
const bareName = (name: string) => name.trim().replace(corporateSuffixes, "").replace(/\.com$/i, "").trim().toLowerCase();

// The title's asset part, without a trailing "(SYMBOL)", must match the instrument's Phoenix name or curated aliases
// once both drop corporate suffixes, and the event's known category must fit the instrument's class: a symbol alone
// could name a different asset (BP plc vs Backpack).
function namesInstrument(assetPart: string | undefined, instrument: Instrument, category: string | null): boolean {
  const venueCategory = category?.trim().toLowerCase();
  const curated = assets[instrument.symbol];
  if (assetPart === undefined || (instrument.name === null && !curated) || !venueCategory || !venueCategories.has(venueCategory)) {
    return false;
  }
  if ((venueCategory === "crypto") !== (instrument.assetClass === "crypto")) return false;
  let name = assetPart.trim();
  const listed = listedSymbol.exec(name);
  if (listed) {
    const symbol = listed[2]?.trim().toUpperCase();
    const symbols = [
      instrument.symbol,
      instrument.symbol.replace(/^k(?=[A-Z])/, ""),
      ...(curated?.symbolAliases ?? []),
    ].map((s) => s.toUpperCase());
    if (symbol === undefined || !symbols.includes(symbol)) return false;
    name = listed[1] ?? "";
  }
  const normalized = bareName(name);
  if (instrument.name !== null && normalized === bareName(instrument.name)) return true;
  if (curated && curated.aliases.some((alias) => bareName(alias) === normalized)) return true;
  return false;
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

// Band, spread and fill checks on one outcome's quotes and asks, then the estimated fill for Jupiter's minimum order.
// Each consumed ask level is its own fill: its cost plus its own rounded-up fee must fit what's left of the deposit.
function fill(market: EventMarket, outcome: Outcome) {
  const {
    minimumDeposit: deposit, minPrice, maxPrice, maxSpread, maxSlippage, contractScale, contractIncrementMicro: increment,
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

/**
 * A price template's leg on one side: YES on a market that moves the belief's way, or NO on one that moves the other
 * way (the NO mirror, matchEvent).
 */
export function quoteEvent(market: EventMarket, instrument: Instrument, outcome: Outcome = "yes"): EventLeg | null {
  const parsed = parseEvent(market, instrument);
  const filled = parsed && fill(market, outcome);
  if (!parsed || !filled) return null;
  const { symbol } = instrument;
  const { kind: condition, strike } = parsed;
  const description = renderEventDescription(symbol, condition, strike, market.closesAt);
  const clause = renderEventCondition(symbol, condition, strike, market.closesAt, outcome);
  return {
    kind: "event",
    condition,
    marketId: market.marketId,
    eventId: market.eventId,
    eventTitle: market.eventTitle,
    title: market.title,
    strike,
    description,
    outcome,
    rulesHash: rulesHash(market),
    ...filled,
    closesAt: market.closesAt,
    reason: `pays about ${formatMoney(filled.estimatedPayout)} if ${clause.toLowerCase()}`,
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

// Words that make the number after them a price level: "to 200", "above 150", "hits 100k".
const targetCue = /\b(?:to|above|below|over|under|past|hit|hits|hitting|reach|reaches|reaching|clear|clears|clearing|break|breaks|breaking|tops?)\s*\$?$/i;
const quoteNumber = /(?<![\p{L}\p{N}.,])(\$)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?([km%x])?(?![\p{L}\p{N}])/giu;

/**
 * Explicit price levels named in a chat quote, in micro-USD: "$200", "sol 200", "100k", "$150k", "65,000".
 * Percentages and multiples ("20%", "2x") are never levels. A year-like number ("2027") or a single digit counts only
 * after "$" or a cue word such as "to" or "above".
 */
export function extractQuoteTargets(quote: string): bigint[] {
  const targets: bigint[] = [];
  for (const match of quote.matchAll(quoteNumber)) {
    const [, dollar, whole = "", fraction = "", suffix = ""] = match;
    const unit = suffix.toLowerCase();
    if (unit === "%" || unit === "x") continue;
    const digits = whole.replaceAll(",", "");
    const cued = dollar !== undefined || targetCue.test(quote.slice(0, match.index));
    const bare = !fraction && !unit && digits === whole;
    if (!cued && bare && (/^(?:19|20)\d\d$/.test(digits) || digits.length === 1)) continue;
    const micro = decimalToMicro(`${digits}${fraction}`) * (unit === "k" ? 1_000n : unit === "m" ? 1_000_000n : 1n);
    if (micro > 0n) targets.push(micro);
  }
  return targets;
}

// A comma directly before digits, with no digit ahead of it ("dip to ,500"), is a level whose leading digits were lost.
const truncatedNumber = /(?<![\p{L}\p{N}]),\d/u;

/** True when the quote names a price level that lost its leading digits, so no strike can be checked against it. */
export function hasTruncatedTarget(quote: string): boolean {
  return truncatedNumber.test(quote);
}

const strikeMicro = (strike: string) => decimalToMicro(strike.replace(/[$,]/g, ""));

// Within ±10% of the level.
const nearTarget = (strike: bigint, target: bigint) => abs(strike - target) * 10n <= target;

/** What the chat and the perp say about where a price template's strike may sit. */
export interface PriceContext {
  /** The perp's current mark in micro-USD. */
  mark?: bigint | null;
  /** The belief's quote, read for an explicit price level. */
  quote?: string;
}

// A bullish strike under the mark, or a bearish one over it, is already in the money and says nothing about the take.
function strikeFits(strike: bigint, direction: Direction, context: PriceContext): boolean {
  const spot = context.mark && context.mark > 0n ? context.mark : null;
  if (spot && (direction === "up" ? strike < spot : strike > spot)) return false;
  return namedLevelFits(strike, context);
}

// A level named in the quote must be the strike, within 10%; a level nowhere near the mark is not a price level.
function namedLevelFits(strike: bigint, { mark, quote }: PriceContext): boolean {
  const spot = mark && mark > 0n ? mark : null;
  const targets = extractQuoteTargets(quote ?? "")
    .filter((target) => !spot || (target * 10n >= spot && target <= spot * 10n));
  return targets.length === 0 || targets.some((target) => nearTarget(strike, target));
}

/** A price template market and the side of it that backs the belief. */
export interface PriceCandidate {
  market: EventMarket;
  outcome: Outcome;
}

/**
 * The template markets that can back a price belief, best first, by code alone:
 *   1. YES on a market that moves the belief's way ("btc dips to $47,500"), its strike out of the money (strikeFits)
 *   2. then, for a bearish belief only, the NO mirror: NO on a market that moves up. A threshold ("btc above
 *      $100,000 on dec 31", or closes above) only with a mark and its strike at or under it, so NO pays only on a
 *      move down; a level the price must reach ("btc hits $150,000") pays NO exactly when that rally never comes.
 * Each group is ranked by its side's price nearest 50¢, then the later close, the volume and the ID. A named price
 * level must be the strike, within 10%, either way. Band, spread and depth are checked when the leg is quoted.
 */
export function priceCandidates(
  events: readonly EventMarket[], instrument: Instrument, direction: Direction, horizon: Horizon, now: number,
  context: PriceContext = {},
): PriceCandidate[] {
  if (hasTruncatedTarget(context.quote ?? "")) return [];
  const window = config.horizons[horizon];
  const native: { market: EventMarket; price: bigint | null }[] = [];
  const mirrored: { market: EventMarket; price: bigint | null }[] = [];
  for (const market of events) {
    const parsed = inWindow(market, window, now) ? parseEvent(market, instrument) : undefined;
    if (!parsed) continue;
    const strike = strikeMicro(parsed.strike);
    if (parsed.direction === direction) {
      if (market.buyYesPriceUsd !== null && strikeFits(strike, direction, context)) native.push({ market, price: market.buyYesPriceUsd });
      continue;
    }
    if (direction !== "down" || market.buyNoPriceUsd === null) continue;
    // A threshold's NO backs the take only with its strike placed against a mark; without one, it isn't offered.
    const reach = parsed.kind === "hit_up";
    const marked = (context.mark ?? 0n) > 0n;
    if (reach ? namedLevelFits(strike, context) : marked && strikeFits(strike, direction, context)) {
      mirrored.push({ market, price: market.buyNoPriceUsd });
    }
  }
  return [
    ...native.sort(bySidePrice).map(({ market }): PriceCandidate => ({ market, outcome: "yes" })),
    ...mirrored.sort(bySidePrice).map(({ market }): PriceCandidate => ({ market, outcome: "no" })),
  ];
}

/** The candidate markets alone, for a caller that refreshes their books before deciding. */
export function rankPriceMarkets(
  events: readonly EventMarket[], instrument: Instrument, direction: Direction, horizon: Horizon, now: number,
  context: PriceContext = {},
): EventMarket[] {
  return priceCandidates(events, instrument, direction, horizon, now, context).map(({ market }) => market);
}

export function matchEvent(
  events: readonly EventMarket[], instrument: Instrument, direction: Direction, horizon: Horizon, now: number,
  context: PriceContext = {},
): EventLeg | null {
  for (const { market, outcome } of priceCandidates(events, instrument, direction, horizon, now, context)) {
    const leg = quoteEvent(market, instrument, outcome);
    if (leg) return leg;
  }
  return null;
}
