// The exact chat words Bluff acts on. Anything else is just chat.
import { displayName } from "../wallets/api.ts";
import { botConfig } from "./config.ts";

export type Call =
  /** "call", "fade" or a 👍 with no amount: Bluff asks how much and buys nothing. */
  | { kind: "plain" }
  | { kind: "amount"; amountMicros: bigint }
  /** Over the typo guard. Not a spending limit. */
  | { kind: "too_big" };

/** A command is one line: text split across lines (or message parts) is chat. */
const lineBreak = /[\n\r\v\f\u0085\u2028\u2029]/;

/**
 * "call", "call 20", "call $20" or "call 7.50", case aside, on one line with only spaces between.
 * "call 20%", "call -5", "call 1e3", "call it" and "call\n20" aren't.
 */
export function parseCall(text: string): Call | undefined {
  if (lineBreak.test(text)) return;
  const match = /^call(?:[\p{Zs}\t]+\$?(\d{1,12})(?:\.(\d{1,2}))?)?$/iu.exec(text.trim());
  if (!match) return;
  const [, whole, cents = ""] = match;
  if (whole === undefined) return { kind: "plain" };
  const amountMicros = BigInt(whole) * 1_000_000n + BigInt(cents.padEnd(2, "0")) * 10_000n;
  if (amountMicros <= 0n) return;
  return amountMicros > botConfig.call.typoGuardMicros ? { kind: "too_big" } : { kind: "amount", amountMicros };
}

/** "call me sam", exactly that form, with a name the setup page would accept. */
export function parseCallMe(text: string): string | undefined {
  if (lineBreak.test(text)) return;
  const name = /^call me (.+)$/i.exec(text.trim())?.[1];
  return name === undefined ? undefined : displayName(name) ?? undefined;
}

/** 👍 in any skin tone. iMessage's thumbs-up tapback arrives as "like" and the adapter maps it here. */
export function isThumbsUp(emoji: string): boolean {
  return /^👍[\u{1F3FB}-\u{1F3FF}]?$/u.test(emoji);
}

/** "20", "$20" or "7.50" as a Call, the same typo guard as parseCall. */
function amountCall(whole: string | undefined, cents = ""): Call | undefined {
  if (whole === undefined) return { kind: "plain" };
  const amountMicros = BigInt(whole) * 1_000_000n + BigInt(cents.padEnd(2, "0")) * 10_000n;
  if (amountMicros <= 0n) return;
  return amountMicros > botConfig.call.typoGuardMicros ? { kind: "too_big" } : { kind: "amount", amountMicros };
}

const space = "[\\p{Zs}\\t]+";
const amount = `\\$?(\\d{1,12})(?:\\.(\\d{1,2}))?`;

/**
 * A call on one kind of a card's legs: "call perp", "call 20 event", "call without event" or "drop event" /
 * "drop event 20" (each keeps the perps). Plain "call" and "call 20" are parseCall's.
 */
export function parseCallOption(text: string): { call: Call; keep: "perp" | "event" } | undefined {
  if (lineBreak.test(text)) return;
  const other = (kind: string) => (kind.toLowerCase() === "perp" ? "event" : "perp");
  const dropped = new RegExp(`^drop${space}(perp|event)(?:${space}${amount})?$`, "iu").exec(text.trim());
  if (dropped) {
    const [, kind, whole, cents] = dropped;
    const call = amountCall(whole, cents);
    return call && { call, keep: other(kind!) };
  }
  const match = new RegExp(`^call(?:${space}${amount})?${space}(?:(perp|event)|without${space}(perp|event))$`, "iu").exec(text.trim());
  if (!match) return;
  const [, whole, cents, kept, without] = match;
  const call = amountCall(whole, cents);
  if (!call) return;
  return { call, keep: kept ? kept.toLowerCase() as "perp" | "event" : other(without!) };
}

/**
 * A bare amount alone on one line: "200", "$200", "200$", "7.50", "$7.50" or "7.50$", by parseCall's rules. Only the
 * loop knows whether it's a call (a reply to a card or to a how-much line), a hint or chat.
 */
export function parseAmount(text: string): Call | undefined {
  if (lineBreak.test(text)) return;
  const match = /^(\$?)(\d{1,12})(?:\.(\d{1,2}))?(\$?)$/u.exec(text.trim());
  if (!match || (match[1] && match[4])) return;
  return amountCall(match[2], match[3]);
}

/** "fade", "fade 20", "fade $20" or "fade 7.50": the other side of a card, by parseCall's rules. */
export function parseFade(text: string): Call | undefined {
  if (lineBreak.test(text)) return;
  const match = new RegExp(`^fade(?:${space}${amount})?$`, "iu").exec(text.trim());
  if (!match) return;
  return amountCall(match[1], match[2]);
}

/** "fold", "close", "cash out", or one of the first two with a ticker: "fold nvda", "close $nvda". */
export function parseFold(text: string): { kind: "fold"; symbol?: string } | undefined {
  if (lineBreak.test(text)) return;
  const said = text.trim();
  if (new RegExp(`^cash${space}out$`, "iu").test(said)) return { kind: "fold" };
  const match = new RegExp(`^(?:fold|close)(?:${space}\\$?([a-z][a-z0-9]{0,9}))?$`, "iu").exec(said);
  if (!match) return;
  return match[1] === undefined ? { kind: "fold" } : { kind: "fold", symbol: match[1].toUpperCase() };
}

export type SocialCommand = "bags" | "board" | "all_talk" | "rivalries" | "recap" | "receipts" | "dashboard";

const socialWords: Record<string, SocialCommand> = {
  bags: "bags", positions: "bags", "my bets": "bags", bets: "bags",
  board: "board", leaderboard: "board", score: "board", scores: "board",
  "all talk": "all_talk", alltalk: "all_talk",
  rivalries: "rivalries", rivalry: "rivalries", fades: "rivalries",
  recap: "recap", digest: "recap",
  receipts: "receipts",
  dashboard: "dashboard", portfolio: "dashboard", "my baskets": "dashboard", web: "dashboard",
};

/** One of the board commands, said alone on one line. */
export function parseSocialCommand(text: string): SocialCommand | undefined {
  if (lineBreak.test(text)) return;
  const said = text.trim().toLowerCase().replace(/[\p{Zs}\t]+/gu, " ");
  return Object.hasOwn(socialWords, said) ? socialWords[said] : undefined;
}

const triggerPhrase = new RegExp(
  `^[\\p{Zs}\\t]*(?:@bluff\\w*[\\p{Zs}\\t,:]*)?(?:bluff|price|bet${space}on)${space}(?:that|this)[\\p{Zs}\\t]*((?:[:,.!?\\-–—][\\s\\S]*)?)$`, "iu",
);
const mention = /^[\p{Zs}\t]*@bluff\w*(?![\p{L}\p{N}])([\s\S]*)$/iu;

/**
 * An ask to price a take now: "bluff that", "bluff this", "price this", "bet on that" (alone, or with the take after
 * a colon or dash: "price this: nvda to 200", never "price this out later"), or "@bluff" before anything else.
 * `take` is the words after the trigger, empty when the take is the message it replies to or the one before.
 * Commands are parsed first: "@bluff board" is "board".
 */
export function parseTrigger(text: string): { take: string } | undefined {
  const rest = triggerPhrase.exec(text)?.[1] ?? mention.exec(text)?.[1];
  return rest === undefined ? undefined : { take: rest.replace(/^[\p{Zs}\t,:.!?\-–—]+/u, "").trim() };
}

/** A leading "bluff", "@bluff" (or Telegram's "@BluffBot"), "bluff," or "bluff:" addressing Bluff; the rest is what was said. */
const address = /^[\p{Zs}\t]*(?:@bluff\w*|bluff)(?:[\p{Zs}\t]*[,:])?[\p{Zs}\t]+/iu;

/** The words a command is read from: "bluff board" and "@bluff bags" are "board" and "bags". */
export function commandText(text: string): string {
  if (lineBreak.test(text)) return text;
  const rest = text.replace(address, "");
  return rest.trim() === "" ? text : rest;
}

/**
 * Whether a message is a command on a card or a board ("call 20", "fade", "fold", "board"), so it's
 * never read as a take. "call me sam" stays in the reader's window: it tells the reader who's who.
 * A bare amount is a command only by where it lands, which the loop decides.
 */
export function isCommand(text: string): boolean {
  const words = commandText(text);
  return Boolean(parseCall(words) ?? parseCallOption(words) ?? parseFade(words) ?? parseFold(words) ?? parseSocialCommand(words));
}
