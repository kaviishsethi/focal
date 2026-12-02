import { assets, MICRO_PER_USD } from "../basket/config.ts";
import { formatMoney } from "../basket/index.ts";
import type { OfferText } from "../basket/index.ts";
import { botConfig } from "./config.ts";
import type { ExecutorOutcome } from "./executor.ts";

const dares = ["you keep saying that", "never put a dollar on it"] as const;
const assetNames = Object.values(assets).flatMap(({ aliases }) => [...aliases]);

export function dareLine(messageId: string): string {
  // Telegram IDs are numbers; Linq's are GUIDs, so those pick by their characters.
  const seed = /^\d+$/.test(messageId)
    ? Number(messageId)
    : [...messageId].reduce((sum, character) => sum + character.charCodeAt(0), 0);
  return seed % dares.length === 0 ? dares[0] : dares[1];
}

export function stockLine(text: string): string | undefined {
  if (/\b(?:are|r) (?:you|u) (?:a )?(?:real )?bot\b|\bis this (?:a )?bot\b/i.test(text)) {
    return "yeah. still better at this than you.";
  }
  if (/\bwhat (?:should (?:i|we) buy|(?:do (?:i|we)|to) buy|would you buy)\b/i.test(text)) {
    return "i don't do picks. say what you think and i'll back it.";
  }
  const asset = text.match(/\b(?:what (?:do you think (?:of|about)|(?:is )?your take on)|thoughts on)\s+(.+?)[?!.\s]*$/i)?.[1];
  if (asset && (/^\$[a-z][a-z0-9]{0,9}$/i.test(asset) || /^[A-Z]{2,6}$/.test(asset)
    || assetNames.some((name) => name === asset.toLowerCase()))) {
    return "i don't have takes. you do.";
  }
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** Telegram's card: the quote, the basket builder's lines, then any labels in bold. */
export function offerCard(text: OfferText, labels: readonly string[]): string | undefined {
  const [quote = "", ...lines] = text.card.lines;
  const blank = labels.length ? [""] : [];
  if ([quote, ...lines, ...blank, ...labels].join("\n").length > botConfig.send.maxTextLength) return undefined;
  return [
    `<blockquote>${escapeHtml(quote)}</blockquote>`,
    ...lines.map(escapeHtml),
    ...blank,
    ...labels.map((label) => `<b>${escapeHtml(label)}</b>`),
  ].join("\n");
}

/** iMessage's card: plain text, the basket builder's lines, any labels, and "call?". */
export function textCard(text: OfferText, labels: readonly string[]): string | undefined {
  const card = [...text.card.lines, ...labels, "call?"].join("\n");
  return card.length > botConfig.send.maxTextLength ? undefined : card;
}

export const lines = {
  alreadyIn: "you're already in.",
  setup: "one link, once. then it's all in here.",
  /** To an iMessage email: its setup link went to them in a 1:1 message, never the group. */
  sentLink: "sent you the link.",
  paused: "you paused me. /access to turn me back on.",
  gone: "that one's gone.",
  tooBig: "say it again with the amount.",
} as const;

/** "$3 is under the minimum for this one. call 5 or more." The minimum is rounded up to whole dollars. */
export function belowMinimumLine(amountMicros: bigint, minimumMicros: bigint): string {
  const dollars = (minimumMicros + MICRO_PER_USD - 1n) / MICRO_PER_USD;
  return `${formatMoney(amountMicros)} is under the minimum for this one. call ${dollars} or more.`;
}

/** What Bluff says when a call or payment didn't plainly go through. "done" is a 👀 reaction instead. */
export function outcomeLine(outcome: ExecutorOutcome, amountMicros: bigint): string | undefined {
  switch (outcome.kind) {
    case "done": return undefined;
    case "insufficient_funds": return "that's more than you've got. add money or call less.";
    case "below_minimum": return belowMinimumLine(amountMicros, outcome.minimumMicros);
    case "failed": return "didn't go through. nothing moved.";
    case "ambiguous": return "not sure that went through. checking.";
  }
}
