import { config } from "../basket/config.ts";
import { findAsset } from "../basket/instruments.ts";
import type { Catalog, Leg } from "../basket/types.ts";
import { normalizeText, parseAmount } from "../split/amount.ts";
import { splitConfig } from "../split/config.ts";
import { clean, nameKey } from "../split/text.ts";
import type { MemberRecord } from "../split/types.ts";
import type { WagerCondition, WagerParse, WagerRefusal } from "./types.ts";

// Reads a loser-pays wager from one chat line, by code alone:
// A  "if btc is above 100k friday, maya buys dinner $120": the author bets maya. True, maya pays; false, the author does.
//    "if btc is under 60k by friday, i'll pay the $45 sushi bill for farah": the author volunteers. True, the author pays
//    farah; false, farah pays the author.
// B  "loser pays dinner $80" in reply to an offer card: the author bets the card's believer. The card's event market
//    decides it, or with a day named ("loser buys drinks $50 friday") its perp's move from now to then.
// Every amount, target, date, name and side is parsed here; anything unclear refuses, and nothing is guessed.

const day = 24 * 60 * 60_000;
// The furthest a deadline can be, so "dec 1" said on dec 2 still reads as next year's.
const maxDays = 366;
const zone = config.event.dateTimeZone;

export interface OfferCard {
  messageId: string;
  // The member whose belief the card backs.
  believerHandle: string;
  legs: readonly Leg[];
}

export interface WagerContext {
  catalog: Pick<Catalog, "instruments" | "perps">;
  // Bluff's record of the group's members, by handle.
  members: ReadonlyMap<string, MemberRecord>;
  // The line's author.
  proposerHandle: string;
  now: number;
  // The offer card the line replies to, if any.
  card?: OfferCard;
}

// The only words that confirm a readback, compared whole the way split's `confirms` compares them, alongside a 👍.
export const wagerConfirmWords = ["deal", "lock", "lock it", "bet", "in", "i'm in", "i’m in", "im in", "yes"] as const;
export const wagerCancelWords = ["cancel", "off", "call it off", "bet's off", "bets off", "no bet", "nvm", "nah", "no", "pass"] as const;

function said(text: string): string {
  return normalizeText(text).trim().toLowerCase().replace(/[.!]+$/, "").replace(/\s+/g, " ");
}

export function isWagerConfirm(text: string): boolean {
  return (wagerConfirmWords as readonly string[]).includes(said(text));
}

export function isWagerCancel(text: string): boolean {
  return (wagerCancelWords as readonly string[]).includes(said(text));
}

// ---- dates, on Bluff's date clock (America/New_York) ----

const parts = new Intl.DateTimeFormat("en-US", {
  timeZone: zone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  hourCycle: "h23",
});

// The calendar day `at` falls on in the zone, as the UTC midnight of that date (a "civil day").
export function civilDay(at: number): number {
  const read = Object.fromEntries(parts.formatToParts(at).map((part) => [part.type, part.value]));
  return Date.UTC(Number(read.year), Number(read.month) - 1, Number(read.day));
}

function offsetAt(at: number): number {
  const read = Object.fromEntries(parts.formatToParts(at).map((part) => [part.type, part.value]));
  const local = Date.UTC(Number(read.year), Number(read.month) - 1, Number(read.day), Number(read.hour) % 24,
    Number(read.minute), Number(read.second));
  return local - Math.floor(at / 1_000) * 1_000;
}

// The instant the civil day ends in the zone: the next day's local midnight, through any DST change.
export function endOfDay(civil: number): number {
  const midnight = civil + day;
  const guess = midnight - offsetAt(midnight);
  return midnight - offsetAt(guess);
}

const weekdays: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4,
  thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const months: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const counts: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };

function dateOf(year: number, month: number, date: number): number | undefined {
  const civil = Date.UTC(year, month - 1, date);
  return new Date(civil).getUTCDate() === date ? civil : undefined;
}

function lastOfMonth(civil: number, ahead: number): number {
  const at = new Date(civil);
  return Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1 + ahead, 0);
}

// The civil day a phrase names, from today: today, tomorrow, a weekday (this one, or today if it's that day), "next"
// a weekday (in next Monday-to-Sunday week), this or next week (ending Sunday), the end of this or next month, "in 3
// days", "in 2 weeks", or a month and day ("dec 10", "10th dec"), this year or, once past, next.
function namedDay(phrase: string, today: number): number | undefined {
  const text = phrase.replace(/^(?:by|on|until|til|till)\s+/, "").replace(/^(?:the\s+)?end\s+of\s+(?=\S)/, "")
    .replace(/^(?:the\s+)?(?=week\b|month\b)/, "");
  const weekday = new Date(today).getUTCDay();
  const thisSunday = today + ((7 - weekday) % 7) * day;
  if (text === "today" || text === "tonight") return today;
  if (/^(?:tomorrow|tmrw|tmr)$/.test(text)) return today + day;
  if (/^(?:this\s+)?(?:week|eow)$/.test(text)) return thisSunday;
  if (text === "next week") return thisSunday + 7 * day;
  if (/^(?:this\s+)?(?:month|eom)$/.test(text)) return lastOfMonth(today, 0);
  if (text === "next month") return lastOfMonth(today, 1);
  const named = /^(this\s+|next\s+)?([a-z]+)$/.exec(text);
  if (named) {
    const target = weekdays[named[2] ?? ""];
    if (target === undefined) return undefined;
    const coming = today + ((target - weekday + 7) % 7) * day;
    return named[1]?.trim() === "next" && coming <= thisSunday ? coming + 7 * day : coming;
  }
  const within = /^in\s+(\d{1,3}|[a-z]+)\s+(days?|weeks?)$/.exec(text);
  if (within) {
    const count = /^\d+$/.test(within[1] ?? "") ? Number(within[1]) : counts[within[1] ?? ""];
    if (!count) return undefined;
    return today + count * (within[2]?.startsWith("week") ? 7 : 1) * day;
  }
  const monthFirst = /^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?$/.exec(text);
  const dayFirst = /^(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]+)$/.exec(text);
  const month = months[(monthFirst?.[1] ?? dayFirst?.[2]) ?? ""];
  const date = Number(monthFirst?.[2] ?? dayFirst?.[1]);
  if (month === undefined || !date) return undefined;
  const year = new Date(today).getUTCFullYear();
  const civil = dateOf(year, month, date);
  if (civil !== undefined && civil >= today) return civil;
  return dateOf(year + 1, month, date);
}

// The end of the day a phrase names, or undefined for anything that isn't one date. Never in the past, never more than
// a year out.
export function parseDeadline(phrase: string, now: number): number | undefined {
  const today = civilDay(now);
  const civil = namedDay(said(phrase).replace(/[,.]+$/, ""), today);
  if (civil === undefined || civil < today || civil > today + maxDays * day) return undefined;
  return endOfDay(civil);
}

// A date phrase at the end of `words` ("... $120 friday", "... by dec 10"), the longest one first.
function takeDeadline(words: readonly string[], now: number): { deadline: number; rest: string[] } | undefined {
  for (let take = Math.min(5, words.length); take >= 1; take -= 1) {
    const deadline = parseDeadline(words.slice(-take).join(" "), now);
    if (deadline !== undefined) return { deadline, rest: words.slice(0, -take) };
  }
  return undefined;
}

// ---- prices, amounts and names ----

// "100k", "$100,000", "140.50", "1.5k", "2m" as micro-USD. Anything finer than a micro-dollar, or not a positive
// number, is not a target.
export function parsePrice(text: string): bigint | undefined {
  const match = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?([km])?$/.exec(text);
  if (!match) return undefined;
  const [, whole = "", fraction = "", suffix] = match;
  const power = 6 + (suffix === "k" ? 3 : suffix === "m" ? 6 : 0) - fraction.length;
  if (power < 0) return undefined;
  const value = BigInt(whole.replaceAll(",", "") + fraction) * 10n ** BigInt(power);
  return value > 0n ? value : undefined;
}

function resolveSymbol(word: string, catalog: WagerContext["catalog"]): string | undefined {
  const subject = word.replace(/^\$/, "").toLowerCase();
  const curated = findAsset(subject);
  const hits = new Set(catalog.instruments.filter(({ symbol, name }) =>
    symbol.toLowerCase() === subject || symbol === curated || name?.toLowerCase() === subject).map(({ symbol }) => symbol));
  const [symbol, ...more] = hits;
  return more.length ? undefined : symbol;
}

function resolveMember(name: string, members: ReadonlyMap<string, MemberRecord>): string | WagerRefusal {
  const key = nameKey(name.replace(/^@/, ""));
  if (key === "") return "unknown_opponent";
  const found = [...members].filter(([, member]) => nameKey(member.name) === key).map(([handle]) => handle);
  if (found.length > 1) return "ambiguous_opponent";
  return found[0] ?? "unknown_opponent";
}

const filler = new Set(["for", "the", "a", "an", "of", "on", "at", "and"]);

// "dinner $120", "for lunch $60", "$80 of drinks": exactly one dollar amount, in whole cents, and what's bought.
function readBill(words: readonly string[]): { amount: bigint; description: string | null } | WagerRefusal {
  const amounts: bigint[] = [];
  const kept: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = (words[index] ?? "").replace(/[,;:!?]+$|\.$/g, "");
    const next = words[index + 1]?.replace(/[,.;:!?]+$/, "");
    if (word.startsWith("$") || (/^\d/.test(word) && (next === "dollars" || next === "bucks"))) {
      const amount = parseAmount(word);
      if (amount === undefined) return "bad_amount";
      amounts.push(amount);
      if (!word.startsWith("$")) index += 1;
      continue;
    }
    kept.push(word);
  }
  const [amount, ...more] = amounts;
  if (amount === undefined) return "no_amount";
  if (more.length || amount <= 0n) return "bad_amount";
  if (amount > splitConfig.maxTotal) return "over_limit";
  const plain = clean(kept.join(" ")).split(" ").filter((word) => word !== "");
  while (plain.length && filler.has(plain[0] ?? "")) plain.shift();
  while (plain.length && filler.has(plain[plain.length - 1] ?? "")) plain.pop();
  const description = plain.slice(0, 4).join(" ");
  return { amount, description: description || null };
}

function words(text: string): string[] {
  return text.split(/\s+/).filter((word) => word !== "");
}

function markOf(symbol: string, catalog: WagerContext["catalog"]): bigint | null | undefined {
  const perp = catalog.perps.find((market) => market.symbol === symbol);
  return perp === undefined ? undefined : perp.mark;
}

const conditionLine = new RegExp(
  "^(?<asset>\\$?[a-z][a-z0-9.]*?)(?:'s|\\s+is|\\s+will\\s+be|\\s+will|\\s+closes)?\\s+"
  + "(?<test>above|over|below|under|hits|hit|reaches|reach|touches|gets\\s+to)\\s+"
  + "(?<price>\\$?\\d[\\d,]*(?:\\.\\d+)?[km]?)(?<rest>(?:\\s+.*)?)$",
);
const consequenceLine = /^(?:then\s+)?(?<name>.+?)(?:'s|\s+is)?\s+(?<verb>buys|pays\s+for|pays|covers|picks\s+up|buying|paying\s+for|paying)\s+(?<rest>.+)$/;
const selfLine = /^(?:then\s+)?(?:i|i'll|ill|i'm|im|me)\b/;
// "i will pay the $45 sushi bill for farah": the speaker volunteers to pay a named member if the condition holds.
const selfPayLine = /^(?:then\s+)?(?:i\s+will|i'll|ill|i)\s+(?:pay\s+for|pay|cover|buy|pick\s+up)\s+(?<rest>.+)$/;

// The member a self-pay line names after its last "for", and the bill around it ("the $45 sushi bill", then any day
// said after the name), so it reads like the other consequence's rest.
function selfPay(consequence: string, now: number): { name: string; rest: string } | undefined {
  const all = words(selfPayLine.exec(consequence)?.groups?.rest ?? "");
  const at = all.lastIndexOf("for");
  if (at < 0) return undefined;
  const after = all.slice(at + 1);
  const day = takeDeadline(after, now);
  const name = (day?.rest ?? after).join(" ");
  if (name === "") return undefined;
  return { name, rest: [...all.slice(0, at), ...after.slice(day?.rest.length ?? after.length)].join(" ") };
}

function refuse(refusal: WagerRefusal): WagerParse {
  return { refusal };
}

// Pattern A: "if <asset> <above|below|hits> <price> [<day>], <name> buys <what> $<amount> [<day>]", or
// "..., i'll pay <what> $<amount> for <name> [<day>]".
function priceWager(text: string, context: WagerContext): WagerParse {
  // The first comma that isn't inside a number, or "then", ends the condition.
  const split = /^if\s+(?<condition>.+?)\s*(?:,(?!\d)|\s+(?=then\s))\s*(?<consequence>.+)$/.exec(text);
  const condition = split?.groups?.condition;
  const consequence = split?.groups?.consequence;
  if (!condition || !consequence) return refuse("not_a_wager");
  const reading = conditionLine.exec(condition)?.groups;
  if (!reading) return refuse("not_a_wager");
  const self = selfLine.test(consequence);
  const volunteered = self ? selfPay(consequence, context.now) : undefined;
  if (self && !volunteered) return refuse("self");
  const paying = volunteered ?? consequenceLine.exec(consequence)?.groups;
  if (!paying) return refuse("not_a_wager");

  const symbol = resolveSymbol(reading.asset ?? "", context.catalog);
  if (symbol === undefined) return refuse("unknown_asset");
  const mark = markOf(symbol, context.catalog);
  if (mark === undefined) return refuse("no_market");
  const target = parsePrice(reading.price ?? "");
  if (target === undefined) return refuse("bad_target");

  const word = (reading.test ?? "").replace(/\s+/g, " ");
  let test: "above" | "below" | "hit_up" | "hit_down";
  if (word === "above" || word === "over") test = "above";
  else if (word === "below" || word === "under") test = "below";
  else {
    // "hits 250" is up from below it and down from above it, so it needs the mark now.
    if (mark === null) return refuse("no_mark");
    if (mark === target) return refuse("already_there");
    test = target > mark ? "hit_up" : "hit_down";
  }

  // The day goes after the condition or at the end of the line; said in both places, it must be the same day.
  const when = (reading.rest ?? "").trim();
  const named = when === "" ? undefined : parseDeadline(when, context.now);
  if (when !== "" && named === undefined) return refuse("bad_deadline");
  const taken = takeDeadline(words(paying.rest ?? ""), context.now);
  const deadline = named ?? taken?.deadline;
  if (deadline === undefined) return refuse("no_deadline");
  if (taken && taken.deadline !== deadline) return refuse("bad_deadline");
  const tail = taken?.rest ?? words(paying.rest ?? "");

  const opponent = resolveMember(paying.name ?? "", context.members);
  if (opponent === "unknown_opponent" || opponent === "ambiguous_opponent") return refuse(opponent);
  if (opponent === context.proposerHandle) return refuse("self");
  const bill = readBill(tail);
  if (typeof bill === "string") return refuse(bill);
  return { proposal: {
    condition: { kind: "price_target", symbol, test, target }, deadline, ...bill, opponentHandle: opponent,
    // A volunteer pays if the condition holds; otherwise whoever they named pays them.
    ifTrueLoserHandle: volunteered ? context.proposerHandle : opponent,
    ifFalseLoserHandle: volunteered ? opponent : context.proposerHandle,
  } };
}

// Pattern B: "loser <buys|pays> <what> $<amount> [<day>]" in reply to an offer card. The author bets against the card's
// believer: true (the belief called it) means the author pays.
function cardWager(text: string, context: WagerContext): WagerParse {
  const reading = /^(?:ok\s+|fine\s+|bet\s+)?loser\s+(?:buys|pays\s+for|pays|covers|picks\s+up)\s+(?<rest>.+)$/.exec(text)?.groups;
  if (!reading) return refuse("not_a_wager");
  const { card } = context;
  if (!card) return refuse("no_card");
  if (card.believerHandle === context.proposerHandle) return refuse("own_card");
  const taken = takeDeadline(words(reading.rest ?? ""), context.now);
  const bill = readBill(taken?.rest ?? words(reading.rest ?? ""));
  if (typeof bill === "string") return refuse(bill);

  let condition: WagerCondition;
  let deadline: number;
  if (taken) {
    // A day named: the card's perp, from where it is now to then.
    const perp = card.legs.find((leg) => leg.kind === "perp");
    if (!perp) return refuse("card_no_leg");
    const mark = markOf(perp.symbol, context.catalog);
    if (mark === undefined) return refuse("no_market");
    if (mark === null || mark <= 0n) return refuse("no_mark");
    condition = { kind: "offer_card", cardMessageId: card.messageId, believerHandle: card.believerHandle, symbol: perp.symbol,
      direction: perp.side === "long" ? "up" : "down", startMark: mark };
    deadline = taken.deadline;
  } else {
    // No day: the card's event market decides it, when it resolves.
    const event = card.legs.find((leg) => leg.kind === "event");
    if (!event) return refuse("no_deadline");
    if (event.closesAt <= context.now) return refuse("bad_deadline");
    condition = { kind: "event_market", marketId: event.marketId, title: event.title, outcome: event.outcome };
    deadline = event.closesAt;
  }
  return { proposal: {
    condition, deadline, ...bill, opponentHandle: card.believerHandle,
    ifTrueLoserHandle: context.proposerHandle, ifFalseLoserHandle: card.believerHandle,
  } };
}

// A line as a wager proposal, or why it isn't one. Only lines that start "if" or "loser" are read at all.
export function parseWager(text: string, context: WagerContext): WagerParse {
  const line = said(text).replace(/[?]+$/, "");
  if (/^(?:ok\s+|fine\s+|bet\s+)?loser\s/.test(line)) return cardWager(line, context);
  if (line.startsWith("if ")) return priceWager(line, context);
  return refuse("not_a_wager");
}
