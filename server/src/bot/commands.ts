// The exact chat words Bluff acts on. Anything else is just chat.
import { displayName } from "../wallets/api.ts";
import { botConfig } from "./config.ts";

export type Call =
  /** "call": the card's amount. */
  | { kind: "card" }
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
  if (whole === undefined) return { kind: "card" };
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
