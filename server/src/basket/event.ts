import { assets, BPS, config, MICRO_PER_USD } from "./config.ts";
import type { AssetSymbol } from "./config.ts";
import { abs, divideUp, formatMoney } from "./money.ts";
import { renderEventDescription } from "./render.ts";
import type { Direction, EventKind, EventLeg, EventMarket, Horizon } from "./types.ts";

const month = "(?:January|February|March|April|May|June|July|August|September|October|November|December)";
const day = `${month} (?:[1-9]|[12]\\d|3[01])`;
const strikePattern = /^\$?((?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?)$/;
const thresholds = [
  { template: new RegExp(`^(.+) (above|below) ___ on ${day}\\?$`, "i"), close: false },
  { template: new RegExp(`^Will (.+) close (above|below) ___ end of ${month}\\?$`, "i"), close: true },
  { template: new RegExp(`^(.+) closes (above|below) ___ on ${day}\\?$`, "i"), close: true },
  { template: new RegExp(`^Will (.+) finish week of ${day} (above|below)___\\?$`, "i"), close: true },
];
const hits = [
  new RegExp(`^What price will (.+) hit (?:in (?:${month}|\\d{4})|on ${day}|${day}-${day})\\??$`, "i"),
  new RegExp(`^What will (.+) hit (?:in ${month} \\d{4}|Week of ${day} \\d{4})\\??$`, "i"),
];

export function findAsset(subject: string): AssetSymbol | undefined {
  const normalized = subject.replace(/^[\p{P}\s$]+|[\p{P}\s$]+$/gu, "").toLowerCase();
  return (Object.keys(assets) as AssetSymbol[]).find((symbol) =>
    assets[symbol].aliases.some((alias) => alias === normalized));
}

export function parseEvent(
  market: EventMarket, symbol: AssetSymbol,
): { direction: Direction; kind: EventKind; strike: string } | undefined {
  const isAsset = (name: string | undefined) => assets[symbol].jupiterNames.some(
    (venueName) => venueName.toLowerCase() === name?.toLowerCase(),
  );
  const thresholdStrike = strikePattern.exec(market.title)?.[1];
  if (thresholdStrike) {
    for (const { template, close } of thresholds) {
      const match = template.exec(market.eventTitle);
      if (match && isAsset(match[1])) {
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
  if (hitStrike
    && hits.some((template) => isAsset(template.exec(market.eventTitle)?.[1]))) {
    const direction = hit[1] === "↑" ? "up" : "down";
    return { direction, kind: `hit_${direction}`, strike: `$${hitStrike}` };
  }
}

export function isOpenEvent(market: EventMarket, now: number): boolean {
  return market.status === "open" && market.closesAt > now;
}

export function quoteEvent(market: EventMarket, symbol: AssetSymbol): EventLeg | null {
  const parsed = parseEvent(market, symbol);
  if (!parsed) return null;
  const {
    deposit, feeBps, feeRounding, minPrice, maxPrice, maxSpread, maxSlippage, contractScale, payoutPerContract,
  } = config.event;
  const { buyYesPriceUsd: buy, sellYesPriceUsd: sell } = market;
  if (buy === null || buy < minPrice || buy > maxPrice || sell === null || buy - sell > maxSpread) return null;
  const asks = [...market.yesAsks].sort((a, b) => a.price < b.price ? -1 : a.price > b.price ? 1 : 0);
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
        deposit,
        averagePrice,
        estimatedContractsMicro,
        estimatedPayout,
        closesAt: market.closesAt,
        reason: `pays about ${formatMoney(estimatedPayout)} if ${reasonClause.toLowerCase()}`,
      };
    }
    remaining -= cost;
    estimatedContractsMicro += ask.contractsMicro;
  }
  return null;
}

export function matchEvent(
  events: readonly EventMarket[], symbol: AssetSymbol, direction: Direction, horizon: Horizon, now: number,
): EventLeg | null {
  const { min, max } = config.horizons[horizon];
  const target = config.event.targetPrice;
  const candidates = events.filter((market): market is EventMarket & { buyYesPriceUsd: bigint } => {
    const untilClose = market.closesAt - now;
    return isOpenEvent(market, now) && untilClose > min && untilClose <= max
      && parseEvent(market, symbol)?.direction === direction && market.buyYesPriceUsd !== null;
  });

  candidates.sort((a, b) => {
    const distanceA = abs(a.buyYesPriceUsd - target);
    const distanceB = abs(b.buyYesPriceUsd - target);
    if (distanceA !== distanceB) return distanceA < distanceB ? -1 : 1;
    if (a.closesAt !== b.closesAt) return a.closesAt > b.closesAt ? -1 : 1;
    if (a.volume !== b.volume) return a.volume > b.volume ? -1 : 1;
    return a.marketId < b.marketId ? -1 : a.marketId > b.marketId ? 1 : 0;
  });

  for (const market of candidates) {
    const leg = quoteEvent(market, symbol);
    if (leg) return leg;
  }
  return null;
}
