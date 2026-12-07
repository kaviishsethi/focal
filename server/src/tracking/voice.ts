// What focal says about a card's baskets. Every number comes from here: whole percent (rounded half
// up), dollars to the cent with a gain rounded down and a loss rounded up, so neither is flattered.
// Names come from focal's member record and the basket's name from the card, never the model.
import { MICRO_PER_CENT } from "../basket/config.ts";
import { abs, divideUp, formatMoney } from "../basket/money.ts";
import { claimStatement, cleanChatText } from "../basket/render.ts";
import type { Basket, EventLeg } from "../basket/index.ts";
import { displayTicker } from "../bot/lookup.ts";

export interface Result {
  name: string;
  /** What went in, and what it's worth now. */
  inMicros: bigint;
  valueMicros: bigint;
}

/** A gain or loss shown to the cent: a gain rounded down, a loss rounded up. Zero below a cent. */
function cents(pnl: bigint): bigint {
  return pnl < 0n ? -divideUp(-pnl, MICRO_PER_CENT) * MICRO_PER_CENT : pnl / MICRO_PER_CENT * MICRO_PER_CENT;
}

/** "+$0.60", "-$0.55", "$0". */
function signedMoney(pnl: bigint): string {
  const shown = cents(pnl);
  return `${shown > 0n ? "+" : ""}${formatMoney(shown)}`;
}

/** "sam +$0.60", "maya -$0.55", "dev $0". */
function signed({ name, pnl }: { name: string; pnl: bigint }): string {
  return `${cleanChatText(name)} ${signedMoney(pnl)}`;
}

/** "up 12%", "down 11%", "flat": the change on what went in. */
function moveWords(inMicros: bigint, valueMicros: bigint): string {
  const change = valueMicros - inMicros;
  const percent = (abs(change) * 200n + inMicros) / (inMicros * 2n);
  return percent === 0n ? "flat" : `${change < 0n ? "down" : "up"} ${percent}%`;
}

/** What a move is about: a ticker ("nvda") for a basket with a perp, else the bet on an outcome ("25 bps decrease"). */
export type Subject = { ticker: string } | { bet: string };

const labelLength = 40;

/** Words that read as dangling at the end of a cut label ("... hit $1.75t by"). */
const danglingTail = /\s+(?:by|on|at|in|of|to|for|the|a|an|or|and|before|after|than|as|with|from|is|will)$/i;

/**
 * Cut to 40 characters at the last word boundary, or at 40 when one word runs past it. A cut on a word
 * boundary then drops any dangling words it leaves at the end ("by", "the"), never the label's first word.
 */
function cut(text: string): string {
  if (text.length <= labelLength) return text;
  const head = text.slice(0, labelLength + 1);
  const space = head.lastIndexOf(" ");
  if (space <= 0) return head.slice(0, labelLength).trim();
  let label = head.slice(0, space).trim();
  while (danglingTail.test(label)) label = label.replace(danglingTail, "");
  return label;
}

const tidy = (text: string) => cleanChatText(text).replace(/["?]/g, "").replace(/\s+/g, " ").trim();

/** A market title that is only a number or threshold ("↑$1.75T", "4.2%", "≥ $1T"), so it needs its event to read. */
const bareThreshold = (title: string) => /\d/.test(title) && !/\p{L}{2,}/u.test(title);

/**
 * A claim market's bet in words. A blank in the event title is filled ("anthropic's valuation hit $1.75t by
 * december 31"); a bare threshold under a named event takes the name ("november unemployment rate 4.2%").
 * Otherwise the market's own title ("25 bps decrease").
 */
function claimBet(leg: Pick<EventLeg, "eventTitle" | "title">): string {
  const statement = claimStatement(leg.eventTitle, leg.title);
  if (statement !== null) return statement;
  const event = leg.eventTitle.trim();
  return bareThreshold(leg.title) && event !== "" && !event.endsWith("?") ? `${event} ${leg.title.trim()}` : leg.title;
}

/**
 * The card's name for its basket. All events: the outcome the market names ("25 bps decrease"), or a
 * price market's condition as the card shows it ("nvda above $200 on dec 20"). Otherwise the ticker.
 */
export function basketSubject(basket: Basket): Subject {
  const [event] = basket.legs;
  if (event?.kind === "event" && basket.legs.every((leg) => leg.kind === "event")) {
    return { bet: cut(tidy(event.condition === null ? claimBet(event) : event.description)) };
  }
  const positions = basket.legs.filter((leg) => leg.kind !== "event");
  const tickers = [...new Set(positions.map((leg) => tidy(displayTicker(leg.symbol))).filter(Boolean))];
  if (tickers.length >= 2) {
    const shown = tickers.slice(0, 2).join(", ");
    const extra = tickers.length > 2 ? ` +${tickers.length - 2}` : "";
    return { ticker: `${shown}${extra}` };
  }
  const primary = basket.instrument?.symbol ?? positions[0]?.symbol ?? "";
  return { ticker: tidy(primary ? displayTicker(primary) : "") };
}

/** "nvda is", or "your "25 bps decrease" position is" ("the … positions are", for several members). */
function subjectWords(subject: Subject, several: boolean): string {
  if ("ticker" in subject) return `${subject.ticker} is`;
  return several ? `the "${subject.bet}" positions are` : `your "${subject.bet}" position is`;
}

/** What the percent measures when it isn't the baskets' value: the ticker's mark, from entry to now. */
export interface Move {
  entry: bigint;
  current: bigint;
}

/**
 * A move, since entry. One member: "sam — nvda is up 12% since entry (+$0.60).", or "sam — your "25 bps
 * decrease" position is down 10% since entry (-$0.50).". Several on one card: "nvda is up 12% since entry.
 * sam +$0.60, maya +$1.20.", the percent on their baskets together.
 *
 * With `tickerMove`, the percent is the ticker's own move (entry mark to the mark now), so a short that
 * gained when nvda fell says "nvda is down 12% since entry (+$0.60).", never the gain as the ticker's move.
 */
export function moveLine(subject: Subject, results: readonly Result[], tickerMove?: Move): string {
  const [only] = results;
  const percent = (inMicros: bigint, valueMicros: bigint) =>
    tickerMove && tickerMove.entry > 0n ? moveWords(tickerMove.entry, tickerMove.current) : moveWords(inMicros, valueMicros);
  if (only && results.length === 1) {
    return `${cleanChatText(only.name)} — ${subjectWords(subject, false)} ${percent(only.inMicros, only.valueMicros)} since entry `
      + `(${signedMoney(only.valueMicros - only.inMicros)}).`;
  }
  const total = (key: "inMicros" | "valueMicros") => results.reduce((sum, result) => sum + result[key], 0n);
  return `${subjectWords(subject, true)} ${percent(total("inMicros"), total("valueMicros"))} since entry. `
    + `${results.map((result) => signed({ name: result.name, pnl: result.valueMicros - result.inMicros })).join(", ")}.`;
}

/**
 * The outcome as the market names it: a claim market whose title names one outcome of its event says
 * it when it resolves yes ("25 bps decrease resolved yes", "anthropic's valuation hit $1.75t by december 31 resolved yes").
 * Otherwise "it resolved yes" or "it resolved no".
 */
export function resolutionPhrase(leg: Pick<EventLeg, "condition" | "eventTitle" | "title">, result: "yes" | "no"): string {
  const title = cleanChatText(claimBet(leg)).replace(/[?.]+$/, "");
  const named = leg.condition === null && leg.title.trim() !== leg.eventTitle.trim() && title !== "" && title !== "yes" && title !== "no";
  return result === "yes" && named ? `${title} resolved yes` : `it resolved ${result}`;
}

/**
 * An event leg's market resolved; each result is that leg's own (what it paid against what went in).
 * Won: "25 bps decrease resolved yes. sam called it (+$4.10).". Lost: "it resolved no. sam -$5.". Several on one
 * card: "it resolved yes. sam +$4.10, maya +$2.05.".
 */
export function resolutionLine(phrase: string, won: boolean, results: readonly Result[]): string {
  const [only] = results;
  if (only && results.length === 1 && won) {
    return `${phrase}. ${cleanChatText(only.name)} called it (${signedMoney(only.valueMicros - only.inMicros)}).`;
  }
  return `${phrase}. ${results.map((result) => signed({ name: result.name, pnl: result.valueMicros - result.inMicros })).join(", ")}.`;
}
