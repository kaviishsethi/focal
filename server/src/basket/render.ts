import { config, MICRO_PER_CENT } from "./config.ts";
import { abs, divideUp, formatMoney, formatPrice } from "./money.ts";
import { payoff, previewAmount } from "./payoff.ts";
import { minimumOf, sizeBasket } from "./size.ts";
import { partOf, partsOf } from "./thesis.ts";
import type { Basket, EventKind, Leg, OfferText, Outcome, SpotLeg, ThesisPart } from "./types.ts";

export function cleanChatText(value: string): string {
  return value.toLowerCase().replace(/[!\p{Extended_Pictographic}\p{Regional_Indicator}️‍⃣]/gu, "").trim();
}

/** A spot leg as the card names it: "buy JITOSOL spot (Jupiter)". */
export function spotLegDescription(leg: Pick<SpotLeg, "symbol">): string {
  return `buy ${leg.symbol} spot (Jupiter)`;
}

/**
 * A leg's side and instrument with its live price: "long NVDA perp · $182.40", "buy JITOSOL spot (Jupiter) · $231.06",
 * "yes 42¢ · NVDA hits $176 by dec 31".
 */
function legLine(leg: Leg): string {
  if (leg.kind === "perp") return `${leg.leverage > 1 ? `${leg.leverage}x ` : ""}${leg.side} ${leg.symbol} perp · ${formatPrice(leg.mark)}`;
  if (leg.kind === "spot") return `${spotLegDescription(leg)} · ${formatPrice(leg.entryPriceMicros)}`;
  return `${leg.outcome} ${(leg.averagePrice + MICRO_PER_CENT / 2n) / MICRO_PER_CENT}¢ · ${leg.description}`;
}

/**
 * A part's words in the chat line: "long nvda and a yes", "buy jitosol spot", "no on btc above $100,000 on dec 31",
 * "yes on this one".
 */
function partLine({ belief, instrument }: ThesisPart, legs: readonly Leg[], single: boolean): string {
  const perp = legs.find((leg) => leg.kind === "perp");
  const spot = legs.find((leg) => leg.kind === "spot");
  const event = legs.find((leg) => leg.kind === "event");
  if (belief.kind === "event") {
    if (!event || perp || spot) throw new RangeError("An event belief's offer has one event leg");
    const claim = event.condition === null ? claimStatement(event.eventTitle, event.title) : null;
    return `${event.outcome} on ${claim ?? (single ? "this one" : cleanChatText(event.description))}`;
  }
  if (!instrument) throw new RangeError("A price belief's offer needs its instrument");
  const ticker = instrument.symbol.toLowerCase();
  if (perp) return `${perp.side} ${ticker}${event ? ` and a ${event.outcome}` : ""}`;
  if (spot) return `buy ${spot.symbol.toLowerCase()} spot${event ? ` and a ${event.outcome}` : ""}`;
  if (!event) throw new RangeError("An offer needs a leg");
  // "yes on btc" reads bullish, so a downside bet, or any no, says what it pays on.
  return belief.direction === "down" || event.outcome === "no"
    ? `${event.outcome} on ${event.description.toLowerCase()}`
    : `yes on ${ticker}`;
}

/** A part's view: "bullish NVDA · a few weeks · medium", or an event's "says it happens · by nov 2028 · high". */
function partSummary({ belief, instrument }: ThesisPart, legs: readonly Leg[], offeredAt: number): string {
  const event = legs.find((leg) => leg.kind === "event");
  const view = belief.kind === "event"
    ? belief.stance === "yes" ? "says it happens" : "says it won't"
    : `${belief.direction === "up" ? "bullish" : "bearish"} ${instrument?.symbol ?? ""}`.trim();
  const horizon = event && belief.kind === "event" && event.closesAt - offeredAt > longDatedMs
    ? `by ${renderMonthYear(event.closesAt)}`
    : config.horizons[belief.horizon].label;
  return [view, horizon, belief.confidence].filter(Boolean).join(" · ");
}

/** "+$4.20", "-$5", "$0": a gain never rounded up, a loss never rounded down. */
function signedMoney(pnl: bigint): string {
  if (pnl < 0n) return formatMoney(-(divideUp(-pnl, MICRO_PER_CENT) * MICRO_PER_CENT));
  return `${pnl >= MICRO_PER_CENT ? "+" : ""}${formatMoney(pnl)}`;
}

/** "at $20: right +$6.10 · flat -$5 · max loss $19.98": the basket sized for `amountMicros`, then its payoff. */
export function previewLine(basket: Basket, amountMicros: bigint, marks: ReadonlyMap<string, bigint> = new Map()): string {
  const sized = sizeBasket(basket, amountMicros);
  if (sized.kind !== "sized") throw new RangeError("A preview is at or above the basket's minimum");
  const { scenarios: [, flat, right], maxLossMicros } = payoff(sized.basket, marks);
  return `at ${formatMoney(amountMicros)}: right ${signedMoney(right.pnlMicros)} · flat ${signedMoney(flat.pnlMicros)}`
    + ` · max loss ${formatMoney(maxLossMicros)}`;
}

/**
 * The offer: one chat line, then the card. The card is the quote, each belief's view and legs with their live prices
 * (a thesis has one block a belief), the least a call takes, and what a call at the preview amount pays when the take
 * is right, when nothing moves, and at most loses. It names instruments, never what to buy, and every number is from
 * code. `marks` are the catalog's, for an event leg's underlying when no perp leg carries one.
 */
export function renderOffer(basket: Basket, marks: ReadonlyMap<string, bigint> = new Map()): OfferText {
  const parts = partsOf(basket).flatMap((part) => {
    const legs = basket.legs.filter((leg) => partOf(basket, leg).belief.id === part.belief.id);
    return legs.length ? [{ part, legs }] : [];
  });
  const said = parts.map(({ part, legs }) => partLine(part, legs, parts.length === 1));
  const line = said.length > 1 ? `${said.slice(0, -1).join(", ")} and ${said.at(-1)}` : said[0]!;
  const minimumMicros = minimumOf(basket);
  const amountMicros = previewAmount(minimumMicros);
  const kinds = new Set(basket.legs.map((leg) => leg.kind));
  return {
    chatLines: [`${line}. card's below.`],
    card: {
      lines: [
        basket.belief.quote,
        ...parts.flatMap(({ part, legs }) => [partSummary(part, legs, basket.offeredAt), ...legs.map(legLine)]),
        `min ${formatMoney(minimumMicros)}`,
        previewLine(basket, amountMicros, marks),
      ],
      amountMicros,
      // The kicker is what a member drops most, so a card with both kinds offers dropping the event.
      ...kinds.size > 1 ? { drop: "event" as const } : {},
    },
  };
}

const longDatedMs = 365 * 24 * 3_600_000;

// "nov 2028", on the same New York day as renderDate.
function renderMonthYear(closesAt: number): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
    timeZone: config.event.dateTimeZone,
  }).format(closesAt - 1).toLowerCase();
}

// Midnight closes end the window on the previous New York day.
export function renderDate(closesAt: number): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: config.event.dateTimeZone,
  }).format(closesAt - 1).toLowerCase();
}

/**
 * When a template's held side pays, as a clause: "BTC is above $100,000 on dec 31" for a yes, "BTC isn't above
 * $100,000 on dec 31" or "BTC doesn't hit $150,000 by dec 31" for a no.
 */
export function renderEventCondition(symbol: string, kind: EventKind, strike: string, closesAt: number, outcome: Outcome): string {
  const yes = {
    above: `is above ${strike} on`, below: `is below ${strike} on`, close_above: `closes above ${strike} on`,
    close_below: `closes below ${strike} on`, hit_up: `hits ${strike} by`, hit_down: `dips to ${strike} by`,
  };
  const no = {
    above: `isn't above ${strike} on`, below: `isn't below ${strike} on`, close_above: `doesn't close above ${strike} on`,
    close_below: `doesn't close below ${strike} on`, hit_up: `doesn't hit ${strike} by`, hit_down: `doesn't dip to ${strike} by`,
  };
  return `${symbol} ${(outcome === "yes" ? yes : no)[kind]} ${renderDate(closesAt)}`;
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

const blank = /_{2,}/;

/**
 * A venue event title with a blank ("Will Anthropic's valuation hit __ by December 31?") and its market's
 * title ("↑$1.75T"): the title written into the blank, its direction arrow dropped since the verb says it.
 * Null when the event title has no blank.
 */
export function fillBlank(eventTitle: string, marketTitle: string): string | null {
  if (!blank.test(eventTitle)) return null;
  const filled = marketTitle.trim().replace(/^[↑↓]\s*/, "");
  return eventTitle.replace(blank, () => filled).replace(/\s+/g, " ").trim();
}

/** A question's words as a claim: lowercased and trimmed, without a leading "will " or a trailing "?" or ".". */
function claimWords(title: string): string {
  return title.toLowerCase().trim().replace(/^will\s+/, "").replace(/[?.]+$/, "").trim();
}

/** A filled-in question as a lowercase claim: "anthropic's valuation hit $1.75t by december 31". Null with no blank. */
export function claimStatement(eventTitle: string, marketTitle: string): string | null {
  const filled = fillBlank(eventTitle, marketTitle);
  return filled === null ? null : claimWords(cleanChatText(filled));
}

// The venue's own words, each condition named once. The market title is left out when it is exactly the event title,
// or written into the event title's blank; the event title when the market title only restates it, the same words but
// for case, a leading "will" and a closing "?" or "." ("Will OpenAI IPO before 2027?", "OpenAI IPO before 2027").
// Any other pair keeps both, so no condition hides.
export function renderClaimDescription(eventTitle: string, marketTitle: string): string {
  const filled = fillBlank(eventTitle, marketTitle);
  if (filled !== null) return filled;
  if (eventTitle.trim() === marketTitle.trim()) return eventTitle;
  return claimWords(eventTitle) === claimWords(marketTitle) ? marketTitle.trim() : `${eventTitle} — ${marketTitle}`;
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
    : `${pnl < 0n ? "-" : "+"}${formatMoney(pnlDisplay)}`;
  const name = cleanChatText(memberName);
  return `${name} — ${symbol.toLowerCase()} is ${move} since entry (${result}).`;
}
