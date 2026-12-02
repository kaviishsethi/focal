import { config, MICRO_PER_CENT } from "./config.ts";
import type { AssetSymbol } from "./config.ts";
import { abs, divideUp, formatMoney } from "./money.ts";
import type { Basket, OfferText } from "./types.ts";

export function renderOffer(basket: Basket): OfferText {
  const { belief, symbol, legs, maxLoss } = basket;
  const ticker = symbol.toLowerCase();
  const perp = legs.find((leg) => leg.kind === "perp");
  const event = legs.find((leg) => leg.kind === "event");
  const chatLines = belief.tell === null ? [] : [`'${belief.tell}' is a tell. half size.`];
  let line: string;
  if (perp) {
    line = `${formatMoney(perp.collateral)} ${perp.side} ${ticker}`;
    if (event) line += ` and ${formatMoney(event.deposit)} on yes`;
  } else if (event) {
    line = `${formatMoney(event.deposit)} yes on ${ticker}`;
  } else {
    throw new RangeError("An offer needs a leg");
  }
  chatLines.push(`${line}. card's below. call?`);

  const direction = belief.direction === "up" ? "bullish" : "bearish";
  const horizon = config.horizons[belief.horizon].label;
  const summary = [`${direction} ${symbol}`, horizon, belief.confidence].filter(Boolean).join(" · ");
  const legLines = legs.map((leg) => leg.kind === "perp"
    ? `${leg.side} ${leg.symbol} perp · ${formatMoney(leg.collateral)}`
    : `yes · ${leg.title} · ${formatMoney(leg.deposit)}`);
  return {
    chatLines,
    card: { lines: [belief.quote, summary, ...legLines, `max loss ${formatMoney(maxLoss)}`], buttonLabel: "Call" },
  };
}

export function renderEventReason(payout: bigint, closesAt: number): string {
  const date = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: config.event.dateTimeZone,
  }).format(closesAt).toLowerCase();
  return `pays ${formatMoney(payout)} if yes by ${date}`;
}

export function renderUpdate(
  memberName: string,
  symbol: AssetSymbol,
  markAtCall: bigint,
  mark: bigint,
  pnl: bigint,
): string {
  if (markAtCall <= 0n) throw new RangeError("The mark at Call must be positive");
  const change = mark - markAtCall;
  const percent = (abs(change) * 100n * 2n + markAtCall) / (markAtCall * 2n);
  const move = percent === 0n ? "flat" : `${change < 0n ? "down" : "up"} ${percent}%`;
  const pnlDisplay = pnl < 0n ? divideUp(-pnl, MICRO_PER_CENT) * MICRO_PER_CENT : pnl;
  const result = pnlDisplay < MICRO_PER_CENT
    ? "flat"
    : `${pnl < 0n ? "down" : "up"} ${formatMoney(pnlDisplay)}`;
  const name = memberName.toLowerCase().replace(/[!\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u200D\u20E3]/gu, "").trim();
  return `${name}. ${symbol.toLowerCase()}'s ${move} since you called it. you're ${result}`;
}
