import { config, MICRO_PER_CENT } from "./config.ts";
import { abs, divideUp, formatMoney } from "./money.ts";
import type { Basket, EventKind, OfferText } from "./types.ts";

export function cleanChatText(value: string): string {
  return value.toLowerCase().replace(/[!\p{Extended_Pictographic}\p{Regional_Indicator}️‍⃣]/gu, "").trim();
}

export function renderOffer(basket: Basket): OfferText {
  const { belief, instrument, legs, maxLoss } = basket;
  const perp = legs.find((leg) => leg.kind === "perp");
  const event = legs.find((leg) => leg.kind === "event");
  const tell = cleanChatText(belief.tell ?? "");
  const chatLines = tell ? [`'${tell}' is a tell. half size.`] : [];
  let line: string;
  let view: string;
  if (belief.kind === "event") {
    if (!event || perp) throw new RangeError("An event belief's offer has one event leg");
    line = `${formatMoney(event.deposit)} on ${event.outcome}`;
    view = belief.stance === "yes" ? "says it happens" : "says it won't";
  } else {
    if (!instrument) throw new RangeError("A price belief's offer needs its instrument");
    const ticker = instrument.symbol.toLowerCase();
    if (perp) {
      line = `${formatMoney(perp.collateral)} ${perp.side} ${ticker}`;
      if (event) line += ` and ${formatMoney(event.deposit)} on yes`;
    } else if (event) {
      line = `${formatMoney(event.deposit)} yes on ${ticker}`;
    } else {
      throw new RangeError("An offer needs a leg");
    }
    view = `${belief.direction === "up" ? "bullish" : "bearish"} ${instrument.symbol}`;
  }
  chatLines.push(`${line}. card's below. call?`);

  const horizon = config.horizons[belief.horizon].label;
  const summary = [view, horizon, belief.confidence].filter(Boolean).join(" · ");
  const legLines = legs.map((leg) => leg.kind === "perp"
    ? `${leg.side} ${leg.symbol} perp · ${formatMoney(leg.collateral)}`
    : `${leg.outcome} · ${leg.description} · ${formatMoney(leg.deposit)}`);
  return {
    chatLines,
    card: { lines: [belief.quote, summary, ...legLines, `max loss ${formatMoney(maxLoss)}`], buttonLabel: "Call" },
  };
}

// Midnight closes end the window on the previous New York day.
export function renderDate(closesAt: number): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: config.event.dateTimeZone,
  }).format(closesAt - 1).toLowerCase();
}

export function renderEventDescription(symbol: string, kind: EventKind, strike: string, closesAt: number): string {
  const phrases = {
    above: `above ${strike} on`,
    below: `below ${strike} on`,
    close_above: `closes above ${strike} on`,
    close_below: `closes below ${strike} on`,
    hit_up: `hits ${strike} by`,
    hit_down: `dips to ${strike} by`,
  };
  return `${symbol} ${phrases[kind]} ${renderDate(closesAt)}`;
}

// The venue's own words, without the market title when it only repeats the event title.
export function renderClaimDescription(eventTitle: string, marketTitle: string): string {
  const plain = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return plain(eventTitle) === plain(marketTitle) ? eventTitle : `${eventTitle} — ${marketTitle}`;
}

export function renderUpdate(
  memberName: string,
  symbol: string,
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
  const name = cleanChatText(memberName);
  return `${name}. ${symbol.toLowerCase()}'s ${move} since you called it. you're ${result}`;
}
