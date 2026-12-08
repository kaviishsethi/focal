import { assets, MICRO_PER_CENT, MICRO_PER_USD } from "../basket/config.ts";
import { formatMoney, spendOf } from "../basket/index.ts";
import { cleanChatText } from "../basket/render.ts";
import { clip, resultWords } from "../social/voice.ts";
import type { Leg, NoOfferReason, OfferText } from "../basket/index.ts";
import { botConfig } from "./config.ts";
import type { Bought, ExecutorOutcome } from "./executor.ts";
import { displayTicker } from "./lookup.ts";

const assetNames = Object.values(assets).flatMap(({ aliases }) => [...aliases]);

/** The line before a group's card: focal priced the take, and anyone may join or take the other side. */
export const offerLine = "priced that on solana if anyone wants in.";

export function stockLine(text: string): string | undefined {
  if (/\b(?:are|r) (?:you|u) (?:a )?(?:real )?bot\b|\bis this (?:a )?bot\b/i.test(text)) {
    return "yeah, i'm an investing agent.";
  }
  if (
    /\bwhat (?:should (?:i|we) buy|(?:do (?:i|we)|to) buy|would you buy)\b/i.test(text)
    || /\bshould (?:i|we) (?:buy|sell|long|short|fade|call|ape(?: into)?)\b/i.test(text)
  ) {
    return "i don't make picks. tell me what you believe and i'll price it.";
  }
  if (
    /\b(?:bullish or bearish|bearish or bullish)\b/i.test(text)
    || /\b(?:are|r) (?:you|u) (?:bullish|bearish|long|short)\b/i.test(text)
    || /\bis\s+(?:the\s+)?(?:\$?[a-z][a-z0-9]{0,9}|[a-z][a-z0-9 ]{1,24})\s+(?:a\s+)?(?:buy|sell|long|short|bullish|bearish)\b/i.test(text)
  ) {
    return "i don't have takes — you do. tell me your view and i'll price it.";
  }
  const asset = text.match(/\b(?:what (?:do you think (?:of|about)|(?:is )?your take on)|thoughts on)\s+(.+?)[?!.\s]*$/i)?.[1];
  if (asset && (/^\$[a-z][a-z0-9]{0,9}$/i.test(asset) || /^[A-Z]{2,6}$/.test(asset)
    || assetNames.some((name) => name === asset.toLowerCase()))) {
    return "i don't have takes — you do. tell me your view and i'll price it.";
  }
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/**
 * What a member can say to a card, with the card's own amount: "call 20 · fade 20 · drop event". Fade only where the
 * social game is on; drop only on a card with both kinds of leg.
 */
export function cueLine(card: OfferText["card"], fade: boolean): string {
  const dollars = card.amountMicros / MICRO_PER_USD;
  return [`call ${dollars}`, ...fade ? [`fade ${dollars}`] : [], ...card.drop ? [`drop ${card.drop}`] : []].join(" · ");
}

/**
 * Telegram's card: the basket builder's lines after the quote, then the cue and any labels in bold. It goes as a
 * reply to the take, which shows the quote, so the card doesn't repeat it.
 */
export function offerCard(text: OfferText, labels: readonly string[], fade: boolean): string | undefined {
  const [, ...lines] = text.card.lines;
  const bold = [cueLine(text.card, fade), ...labels];
  if ([...lines, "", ...bold].join("\n").length > botConfig.send.maxTextLength) return undefined;
  return [...lines.map(escapeHtml), "", ...bold.map((line) => `<b>${escapeHtml(line)}</b>`)].join("\n");
}

/** iMessage's card: plain text, the basket builder's lines, any labels, and the cue last. */
export function textCard(text: OfferText, labels: readonly string[], fade: boolean): string | undefined {
  const card = [...text.card.lines, ...labels, cueLine(text.card, fade)].join("\n");
  return card.length > botConfig.send.maxTextLength ? undefined : card;
}

export const lines = {
  alreadyIn: "you're already in.",
  setup: "one link, once. then it's all in here.",
  /** To an iMessage email: its setup link went to them in a 1:1 message, never the group. */
  sentLink: "sent you the link.",
  /** To an iMessage email that has never texted focal's line, which it must before focal can send it the link. */
  textFirst: "text me first. then call again.",
  paused: "you paused me. /access to turn me back on.",
  gone: "that one's gone.",
  /** An unthreaded call or fade after a take that got no card: the newest card isn't what they meant. */
  noCard: "no card for that one. reply to a card to call or fade it.",
  tooBig: "say it again with the amount.",
  /** A fade with no card to land on: unlike a bare "call", "fade" alone is never chat. */
  noCardToFade: "no card to fade.",
  cantFade: "can't fade that one right now.",
  nothingToFold: "nothing open to close.",
  foldFailed: "didn't close. still yours.",
  foldUnsure: "not sure that closed. checking.",
  noReceipts: "no receipts yet.",
  /** "focal that" with nothing to read: a reply to something focal can't see, or an empty chat. */
  noTarget: "can't see that one. reply to the take.",
  noTake: "i don't see a take in that.",
  readFailed: "couldn't read that. try again.",
  noMarket: "couldn't find a market for that one.",
  dashboard: "everything you've called, live:",
  noDashboard: "dashboard's not set up here yet.",
} as const;

/**
 * A DM's cue: "invest 20", and "drop event" on a card with both kinds of leg. There's no fade in a DM: nobody's on
 * the other side.
 */
export function dmCueLine(card: OfferText["card"]): string {
  return [`invest ${card.amountMicros / MICRO_PER_USD}`, ...card.drop ? [`drop ${card.drop}`] : []].join(" · ");
}

/**
 * A DM's card: the basket builder's lines (the view, each leg at its price, the minimum and the payoff preview), any
 * labels, and the DM cue last. On Telegram it's HTML and leaves out the quote its reply already shows, as offerCard.
 */
export function dmCard(text: OfferText, labels: readonly string[], html: boolean): string | undefined {
  if (!html) {
    const card = [...text.card.lines, ...labels, dmCueLine(text.card)].join("\n");
    return card.length > botConfig.send.maxTextLength ? undefined : card;
  }
  const body = text.card.lines[0]?.startsWith("“") ? text.card.lines.slice(1) : text.card.lines;
  const bold = [dmCueLine(text.card), ...labels];
  if ([...body, "", ...bold].join("\n").length > botConfig.send.maxTextLength) return undefined;
  return [...body.map(escapeHtml), "", ...bold.map((line) => `<b>${escapeHtml(line)}</b>`)].join("\n");
}

/** What focal says in a member's 1:1 chat where a group's line wouldn't fit. Everything else is `lines`. */
export const dmLines = {
  help: [
    "text me what you think moves: \"nvda rips this month.\"",
    "i build the basket. say invest 20, or any amount, to back it.",
    "portfolio · balance · close · dashboard",
  ].join("\n"),
  /** A group's boards, fades and tabs, asked for in a DM. */
  groupOnly: "add me to a group chat for boards and splits. say focal that on a take there. here it's just your portfolio.",
  noTake: "not sure what view to price there. tell me what you think moves and i'll price it.",
  /** "invest 50" or a bare amount with no card in the DM yet. */
  noCardYet: "nothing to invest in yet. tell me what you think happens.",
  noCard: "that take didn't get a card. say it again or pick another.",
  /** Right after a card, to a member with no wallet: the link follows. */
  nudge: "one link and you're set. then say invest 20.",
  /** After a few DM messages (research, quotes, agents) from a member with no wallet: the link follows. */
  chatNudge: "ready to put money behind a take? one link to set up your wallet:",
  /** Hard gate once an unfunded DM user exhausts their free preview messages: no more LLM calls until set up. */
  setupGate: "finish setting up your wallet to keep chatting and trading:",
  setUp: "you're set up.",
  balanceUnknown: "couldn't read your balance. it's on your dashboard.",
  addFunds: "add funds here:",
  access: "pause me or turn me back on here:",
} as const;

/** "$42.10 in your wallet." */
export function balanceLine(balanceMicros: bigint): string {
  return `${formatMoney(balanceMicros)} in your wallet.`;
}

/** Why an asked-for take got no card, in a line. */
export function noOfferLine(reason: NoOfferReason): string {
  switch (reason) {
    case "daily_cap": return "that's your limit for today.";
    case "repeat": return "already priced that one.";
    case "stale_prices": return "prices are stale. try again in a minute.";
    case "unknown_subject": case "no_market": case "no_price": return lines.noMarket;
  }
}

/** What the group hears when focal sends a member to setup (the loop's setupTexts). */
export interface SetupLines {
  /** Before the link: an iMessage phone's plain link, or a Telegram deep link. */
  setup: string;
  /** An iMessage email's link went to them privately. */
  sentLink: string;
  /** An iMessage email focal can't text until they text it. */
  textFirst: string;
}

/**
 * Right after a card, to the take's author when they aren't set up, by name so the group knows who it's for: "sam,
 * one link first. then call it in here." Nobody has called yet, so nothing says "again".
 */
export function nudgeLines(name: string): SetupLines {
  const who = cleanChatText(name);
  const named = (line: string) => (who ? `${who}, ${line}` : line);
  return {
    setup: named("one link first. then call it in here."),
    sentLink: named(lines.sentLink),
    textFirst: named("text me first. then call it in here."),
  };
}

/** "call perp" on a card without one: "no perp on that one." */
export function noLegLine(keep: "perp" | "event"): string {
  return `no ${keep} on that one.`;
}

/** A close that came off: "closed nvda. you're up $1.40." A bet has no ticker: "closed. you're down $0.80." */
export function foldLine(ticker: string | undefined, pnlMicros: bigint): string {
  return `closed${ticker ? ` ${ticker}` : ""}. you're ${resultWords(pnlMicros)}.`;
}

/**
 * The group's newest receipts, one a line, each with its link when there's a public URL. A thesis that built several
 * holdings stamps one receipt per holding, all the same words: it shows once, with its newest receipt's link.
 */
export function receiptsLine(
  receipts: readonly { memberId: string; quote: string; commitmentHash: string; status: string }[],
  nameOf: (handle: string) => string, publicUrl?: string, rows = 5,
): string {
  if (!receipts.length) return lines.noReceipts;
  const said = new Set<string>();
  const distinct = receipts.filter((receipt) => {
    const key = `${receipt.memberId}\n${receipt.quote}\n${receipt.status}`;
    if (said.has(key)) return false;
    said.add(key);
    return true;
  });
  return ["receipts", ...distinct.slice(0, rows).map((receipt) => {
    const where = receipt.status === "stamped" ? "on chain" : "kept here";
    const link = publicUrl ? ` ${publicUrl}/r/${receipt.commitmentHash.slice(0, 12)}` : "";
    return `${cleanChatText(nameOf(receipt.memberId))}: "${clip(cleanChatText(receipt.quote))}" ${where}.${link}`;
  })].join("\n");
}

/**
 * A plain call, fade or 👍 on a card: "how much? say call 20. min $12.12." The example is $20, or the minimum in whole
 * dollars when that's more; `keep` names the one leg called ("call 20 perp").
 */
export function howMuchLine(verb: "call" | "fade" | "invest", minimumMicros: bigint, keep?: "perp" | "event"): string {
  const dollars = (minimumMicros + MICRO_PER_USD - 1n) / MICRO_PER_USD;
  const example = dollars > 20n ? dollars : 20n;
  return `how much? say ${verb} ${example}${keep ? ` ${keep}` : ""}. min ${formatMoney(minimumMicros)}.`;
}

/**
 * A loose amount right after a card ("200$"): "say call 200 to back it." The amount reads as the how-much line's
 * example does, with no "$", and keeps its cents ("say call 7.50 to back it.").
 */
export function hintLine(amountMicros: bigint): string {
  const cents = (amountMicros % MICRO_PER_USD) / MICRO_PER_CENT;
  const amount = `${amountMicros / MICRO_PER_USD}${cents ? `.${String(cents).padStart(2, "0")}` : ""}`;
  return `say call ${amount} to back it.`;
}

/** "$3 is under the minimum for this one. call 5 or more." The minimum is rounded up to whole dollars. */
export function belowMinimumLine(amountMicros: bigint, minimumMicros: bigint, verb: "call" | "invest" = "call"): string {
  const dollars = (minimumMicros + MICRO_PER_USD - 1n) / MICRO_PER_USD;
  return `${formatMoney(amountMicros)} is under the minimum for this one. ${verb} ${dollars} or more.`;
}

/** What focal says when a call or payment didn't plainly go through. "done" is a 👀 reaction and boughtLine instead. */
export function outcomeLine(outcome: ExecutorOutcome, amountMicros: bigint): string | undefined {
  switch (outcome.kind) {
    case "done": return undefined;
    case "insufficient_funds": return "that's more than you've got. add money or call less.";
    case "below_minimum": return belowMinimumLine(amountMicros, outcome.minimumMicros);
    case "failed": return "didn't go through. nothing moved.";
    case "ambiguous": return "not sure that went through. checking.";
  }
}

/** A leg's side and instrument as focal names them: "long sol", "buy nvda", "yes on fed cuts in december". */
export function legWhat(leg: Leg): string {
  if (leg.kind === "perp") return `${leg.leverage > 1 ? `${leg.leverage}x ` : ""}${leg.side} ${displayTicker(leg.symbol).toLowerCase()}`;
  if (leg.kind === "spot") return `buy ${displayTicker(leg.symbol).toLowerCase()}`;
  return `${leg.outcome} on ${leg.description.toLowerCase()}`;
}

/**
 * A leg as focal names it in a report: "long sol $3.90", "yes on fed cuts in december $5". `spentMicros`: what its step
 * actually put in, when there is one; otherwise the leg's own amount.
 */
export function legName(leg: Leg, spentMicros = spendOf(leg)): string {
  return `${legWhat(leg)} ${formatMoney(spentMicros)}`;
}

/** What a bought call's legs put in, together. */
export const boughtSpend = ({ legs }: Bought) => legs.reduce((sum, leg) => sum + leg.spentMicros, 0n);

/**
 * After the 👀, what a call bought, in one line: each leg at what it actually put in, then a first trade's gas swap
 * (it came out of the amount), then what's left of the amount when that's a cent or more.
 * "filled. short btc $97.68, yes on btc dips to $47,500 by dec 31 $100. $2.32 stays in your wallet."
 */
export function boughtLine(bought: Bought, amountMicros: bigint): string {
  const spent = [
    ...bought.legs.map(({ name, spentMicros }) => `${name} ${formatMoney(spentMicros)}`),
    ...bought.gasMicros > 0n ? [`${formatMoney(bought.gasMicros)} to sol for fees`] : [],
  ];
  const leftover = amountMicros - bought.gasMicros - boughtSpend(bought);
  return `filled. ${spent.join(", ")}.${leftover >= MICRO_PER_CENT ? ` ${formatMoney(leftover)} stays in your wallet.` : ""}`;
}

/** in: it holds now. waiting: placed, the keeper hasn't filled it yet. unfilled: placed, never filled. */
export type LegResult = "in" | "waiting" | "unfilled" | "not_in" | "unsure";

const joined = (names: readonly string[]) =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * What focal says after a live call that didn't plainly go in (boughtLine says one that did), one
 * message each. gasMicros is the swap that landed, or 0.
 */
export function basketLines(gasMicros: bigint, legs: readonly { name: string; result: LegResult }[]): string[] {
  const named = (result: LegResult) => legs.filter((leg) => leg.result === result).map((leg) => leg.name);
  const [landed, waiting, unfilled, missed, unsure] = [named("in"), named("waiting"), named("unfilled"), named("not_in"), named("unsure")];
  const gas = gasMicros > 0n ? `about ${formatMoney(gasMicros)} of that went to sol for network fees. it stays yours.` : undefined;
  const partial = landed.length + waiting.length > 0 && missed.length + unfilled.length + unsure.length > 0;
  if (landed.length + waiting.length + unfilled.length + unsure.length === 0) {
    return gas ? ["didn't go through.", gas, "nothing else moved."] : [];
  }
  return [
    ...partial && landed.length ? [`${joined(landed)} went in.`] : [],
    ...waiting.length ? [`${joined(waiting)} is in, waiting to fill.`] : [],
    ...unfilled.length ? [`${joined(unfilled)} didn't fill.`] : [],
    ...unsure.length ? [`not sure about ${joined(unsure)} yet. checking.`] : [],
    ...missed.length ? [`${joined(missed)} didn't go through. nothing moved on ${missed.length > 1 ? "those" : "it"}.`] : [],
    ...gas ? [gas] : [],
  ];
}

