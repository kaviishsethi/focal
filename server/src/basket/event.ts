import { assets, BPS, config } from "./config.ts";
import type { AssetSymbol } from "./config.ts";
import { abs, divideUp } from "./money.ts";
import { renderEventReason } from "./render.ts";
import type { Direction, EventLeg, EventMarket, Horizon } from "./types.ts";

const month = "(?:January|February|March|April|May|June|July|August|September|October|November|December)";
const day = `${month} (?:[1-9]|[12]\\d|3[01])`;
const strike = /^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
const thresholds = [
  new RegExp(`^(.+) (above|below) ___ on ${day}\\?$`, "i"),
  new RegExp(`^Will (.+) close (above|below) ___ end of ${month}\\?$`, "i"),
  new RegExp(`^(.+) closes (above|below) ___ on ${day}\\?$`, "i"),
  new RegExp(`^Will (.+) finish week of ${day} (above|below)___\\?$`, "i"),
];
const hits = [
  new RegExp(`^What price will (.+) hit (?:in (?:${month}|\\d{4})|on ${day}|${day}-${day})\\?$`, "i"),
  new RegExp(`^What will (.+) hit (?:in ${month} \\d{4}|Week of ${day} \\d{4})\\?$`, "i"),
];

export function findAsset(subject: string): AssetSymbol | undefined {
  const normalized = subject.replace(/^[\p{P}\s$]+|[\p{P}\s$]+$/gu, "").toLowerCase();
  return (Object.keys(assets) as AssetSymbol[]).find((symbol) =>
    assets[symbol].aliases.some((alias) => alias === normalized));
}

export function eventDirection(market: EventMarket, symbol: AssetSymbol): Direction | undefined {
  const isAsset = (name: string | undefined) => assets[symbol].jupiterNames.some(
    (venueName) => venueName.toLowerCase() === name?.toLowerCase(),
  );
  for (const template of thresholds) {
    const match = template.exec(market.eventTitle);
    if (match && isAsset(match[1]) && strike.test(market.title)) {
      return match[2]?.toLowerCase() === "above" ? "up" : "down";
    }
  }

  const hitStrike = /^([↑↓]) (.+)$/.exec(market.title);
  if (hitStrike?.[2] && strike.test(hitStrike[2])
    && hits.some((template) => isAsset(template.exec(market.eventTitle)?.[1]))) {
    return hitStrike[1] === "↑" ? "up" : "down";
  }
}

export function isOpenEvent(market: EventMarket, now: number): boolean {
  return market.status === "open" && market.closesAt > now;
}

export function quoteEvent(market: EventMarket): EventLeg | null {
  const { deposit, feeBps, minPrice, maxPrice, maxSlippage, contractScale, payoutPerContract } = config.event;
  const price = market.buyYesPriceUsd;
  const bestAsk = market.yesAsks[0]?.price;
  if (price === null || price < minPrice || price > maxPrice || bestAsk === undefined) return null;

  // Price times micro-contracts retains sub-micro-USD precision while walking the book.
  const premium = deposit - divideUp(deposit * feeBps, BPS);
  let remaining = premium * contractScale;
  let estimatedContractsMicro = 0n;
  for (const ask of market.yesAsks) {
    if (ask.price > bestAsk + maxSlippage) return null;
    const cost = ask.price * ask.contractsMicro;
    if (cost >= remaining) {
      estimatedContractsMicro += remaining / ask.price;
      remaining %= ask.price; // Residual smaller than one micro-contract.
      const spent = premium * contractScale - remaining;
      const averagePrice = divideUp(spent, estimatedContractsMicro);
      const estimatedPayout = estimatedContractsMicro * payoutPerContract / contractScale;
      return {
        kind: "event",
        marketId: market.marketId,
        eventId: market.eventId,
        title: market.title,
        outcome: "yes",
        deposit,
        averagePrice,
        estimatedContractsMicro,
        estimatedPayout,
        closesAt: market.closesAt,
        reason: renderEventReason(estimatedPayout, market.closesAt),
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
      && eventDirection(market, symbol) === direction && market.buyYesPriceUsd !== null;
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
    const leg = quoteEvent(market);
    if (leg) return leg;
  }
  return null;
}
