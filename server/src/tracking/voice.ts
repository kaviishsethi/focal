// What Bluff says about a card's baskets. Every number comes from here: whole percent (rounded half
// up), dollars to the cent with a gain rounded down and a loss rounded up, so neither is flattered.
// Names come from Bluff's member record and the basket's name from the card, never the model.
import { MICRO_PER_CENT } from "../basket/config.ts";
import { abs, divideUp, formatMoney } from "../basket/money.ts";
import { cleanChatText } from "../basket/render.ts";
import type { Basket, EventLeg } from "../basket/index.ts";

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

/** "up $0.60", "down $5", "flat". */
function resultWords(pnl: bigint): string {
  const shown = cents(pnl);
  return shown === 0n ? "flat" : `${shown < 0n ? "down" : "up"} ${formatMoney(abs(shown))}`;
}

/** "sam +$0.60", "maya -$0.55", "dev $0". */
function signed({ name, pnl }: { name: string; pnl: bigint }): string {
  const shown = cents(pnl);
  return `${cleanChatText(name)} ${shown > 0n ? "+" : ""}${formatMoney(shown)}`;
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

/** Cut to 40 characters at the last word boundary, or at 40 when one word runs past it. */
function cut(text: string): string {
  if (text.length <= labelLength) return text;
  const head = text.slice(0, labelLength + 1);
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : head.slice(0, labelLength)).trim();
}

const tidy = (text: string) => cleanChatText(text).replace(/["?]/g, "").replace(/\s+/g, " ").trim();

/**
 * The card's name for its basket. All events: the outcome the market names ("25 bps decrease"), or a
 * price market's condition as the card shows it ("nvda above $200 on dec 20"). Otherwise the ticker.
 */
export function basketSubject(basket: Basket): Subject {
  const [event] = basket.legs;
  if (event?.kind === "event" && basket.legs.every((leg) => leg.kind === "event")) {
    return { bet: cut(tidy(event.condition === null ? event.title : event.description)) };
  }
  const perp = basket.legs.find((leg) => leg.kind === "perp");
  return { ticker: tidy(basket.instrument?.symbol ?? perp?.symbol ?? "") };
}

/** "nvda's", or "your "25 bps decrease" bet is" (bets are, for several members). */
function subjectWords(subject: Subject, several: boolean): string {
  return "ticker" in subject ? `${subject.ticker}'s` : `your "${subject.bet}" ${several ? "bets are" : "bet is"}`;
}

/**
 * A move, since the call. One member: "sam. nvda's up 12% since you called it. you're up $0.60", or
 * "sam. your "25 bps decrease" bet is down 10% since you called it. you're down $0.50". Several on one
 * card: "nvda's up 12% since the call. sam +$0.60, maya +$1.20", the percent on their baskets together.
 */
export function moveLine(subject: Subject, results: readonly Result[]): string {
  const [only] = results;
  if (only && results.length === 1) {
    return `${cleanChatText(only.name)}. ${subjectWords(subject, false)} ${moveWords(only.inMicros, only.valueMicros)} since you called it. `
      + `you're ${resultWords(only.valueMicros - only.inMicros)}`;
  }
  const total = (key: "inMicros" | "valueMicros") => results.reduce((sum, result) => sum + result[key], 0n);
  return `${subjectWords(subject, true)} ${moveWords(total("inMicros"), total("valueMicros"))} since the call. `
    + results.map((result) => signed({ name: result.name, pnl: result.valueMicros - result.inMicros })).join(", ");
}

/**
 * The outcome as the market names it: a claim market whose title names one outcome of its event says
 * it when it resolves yes ("25 bps decrease"). Otherwise "it resolved yes" or "it resolved no".
 */
export function resolutionPhrase(leg: Pick<EventLeg, "condition" | "eventTitle" | "title">, result: "yes" | "no"): string {
  const title = cleanChatText(leg.title).replace(/[?.]+$/, "");
  const named = leg.condition === null && leg.title.trim() !== leg.eventTitle.trim() && title !== "" && title !== "yes" && title !== "no";
  return result === "yes" && named ? title : `it resolved ${result}`;
}

/**
 * An event leg's market resolved; each result is that leg's own (what it paid against what went in).
 * Won: "it resolved yes. sam, you called it. you're up $4.10". Lost: "it resolved no. sam, you're
 * down $5". Several on one card: "it resolved yes. sam +$4.10, maya +$2.05".
 */
export function resolutionLine(phrase: string, won: boolean, results: readonly Result[]): string {
  const [only] = results;
  if (only && results.length === 1) {
    const name = cleanChatText(only.name);
    return `${phrase}. ${won ? `${name}, you called it.` : `${name},`} you're ${resultWords(only.valueMicros - only.inMicros)}`;
  }
  return `${phrase}. ${results.map((result) => signed({ name: result.name, pnl: result.valueMicros - result.inMicros })).join(", ")}`;
}
