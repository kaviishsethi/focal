// The exact chat words Bluff acts on. Anything else is just chat.
import { displayName } from "../wallets/api.ts";
import { botConfig } from "./config.ts";

export type Call =
  /** "call": the card's amount. */
  | { kind: "card" }
  | { kind: "amount"; amountMicros: bigint }
  /** Over the typo guard. Not a spending limit. */
  | { kind: "too_big" };

/** "call", "call 20", "call $20" or "call 7.50", case aside. "call 20%", "call -5", "call 1e3" and "call it" aren't. */
export function parseCall(text: string): Call | undefined {
  const match = /^call(?:\s+\$?(\d{1,12})(?:\.(\d{1,2}))?)?$/i.exec(text.trim());
  if (!match) return;
  const [, whole, cents = ""] = match;
  if (whole === undefined) return { kind: "card" };
  const amountMicros = BigInt(whole) * 1_000_000n + BigInt(cents.padEnd(2, "0")) * 10_000n;
  if (amountMicros <= 0n) return;
  return amountMicros > botConfig.call.typoGuardMicros ? { kind: "too_big" } : { kind: "amount", amountMicros };
}

/** "call me sam", exactly that form, with a name the setup page would accept. */
export function parseCallMe(text: string): string | undefined {
  const name = /^call me (.+)$/i.exec(text.trim())?.[1];
  return name === undefined ? undefined : displayName(name) ?? undefined;
}

/** 👍 in any skin tone. iMessage's thumbs-up tapback arrives as "like" and the adapter maps it here. */
export function isThumbsUp(emoji: string): boolean {
  return /^👍[\u{1F3FB}-\u{1F3FF}]?$/u.test(emoji);
}
