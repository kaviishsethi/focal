// Bluff's lines about the group's tab, by CHARACTER.md: lowercase, short, no exclamation marks, no bullets, one emoji at
// most (👍), and every dollar amount from formatCents. Names come in already resolved; nothing here does math beyond
// days since a date.
import { formatCents } from "../ledger/index.ts";

const day = 24 * 3_600_000;
const countWords = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const count = (n: number) => countWords[n] ?? String(n);

/** "a, b and c" reads as a list; Bluff's are plain commas: "maya, dev, jo". */
const list = (names: readonly string[]) => names.join(", ");
/** "$84 for dinner" or "$84". */
const bill = (totalCents: bigint, label: string | undefined) => `${formatCents(totalCents)}${label ? ` for ${label}` : ""}`;

/** Whole days since `since`, from code. */
export const daysSince = (since: number, now: number) => Math.max(0, Math.floor((now - since) / day));

/** ", 9 days" when it's been three or more. */
const age = (since: number, now: number) => {
  const days = daysSince(since, now);
  return days >= 3 ? `, ${days} days` : "";
};

/** "an $84", "an $11", "an $18,000", but "a $110": by how the dollars are said. */
function anBefore(cents: bigint): boolean {
  const dollars = String(cents / 100n);
  return dollars.startsWith("8") || (dollars.length % 3 === 2 && /^1[18]/.test(dollars));
}

/** "the extra cent's on sam." */
const extraCents = (remainderCents: bigint, payer: string) =>
  remainderCents === 1n ? ` the extra cent's on ${payer}.` : remainderCents > 1n ? ` the extra ${remainderCents} cents are on ${payer}.` : "";

export interface ShareLine {
  name: string;
  cents: bigint;
}

/**
 * A logged bill: "$84 for dinner. sam paid. maya, dev, jo $21 each." (the extra cent named), or each share when they
 * differ: "$84 for dinner. sam paid. maya $25, dev $30."
 */
export function splitLine(
  totalCents: bigint, label: string | undefined, payer: string, others: readonly ShareLine[], remainderCents: bigint,
): string {
  const head = `${bill(totalCents, label)}. ${payer} paid.`;
  const owing = others.filter((share) => share.cents > 0n);
  if (!owing.length) return head;
  const same = owing.every((share) => share.cents === owing[0]!.cents);
  const parts = same
    ? `${list(owing.map((share) => share.name))} ${formatCents(owing[0]!.cents)}${owing.length > 1 ? " each" : ""}.`
    : `${list(owing.map((share) => `${share.name} ${formatCents(share.cents)}`))}.`;
  return `${head} ${parts}${extraCents(remainderCents, payer)}`;
}

/** "$84, 4 ways: sam, maya, dev, jo. $21 each. sam, 👍 if that's right." */
export function waysReadback(
  totalCents: bigint, label: string | undefined, ways: number, payer: string, names: readonly string[], eachCents: bigint,
  remainderCents: bigint,
): string {
  return `${bill(totalCents, label)}, ${ways} ways: ${list(names)}. ${formatCents(eachCents)} each.${extraCents(remainderCents, payer)}`
    + ` ${payer}, 👍 if that's right.`;
}

/** "dev owes sam $40. for gas." */
export const iouLine = (debtor: string, creditor: string, amountCents: bigint, label: string | undefined) =>
  `${debtor} owes ${creditor} ${formatCents(amountCents)}.${label ? ` for ${label}.` : ""}`;

/** "sam's paid the last three. sam, you're the group's bank now." */
export const bankQuip = (payer: string, streak: number) =>
  `${payer}'s paid the last ${count(streak)}. ${payer}, you're the group's bank now.`;

export interface BalanceLine {
  from: string;
  to: string;
  amountCents: bigint;
  since: number;
}

/** "tabs\nmaya owes sam $21\ndev owes sam $61, 9 days", or "nobody owes anybody. weird." */
export function tabsLine(balances: readonly BalanceLine[], now: number): string {
  if (!balances.length) return "nobody owes anybody. weird.";
  return ["tabs", ...balances.map((b) => `${b.from} owes ${b.to} ${formatCents(b.amountCents)}${age(b.since, now)}`)].join("\n");
}

/** "maya. you owe sam $21. dev owes you $10, 4 days.", or "maya. you're square." */
export function myTabLine(name: string, owes: readonly BalanceLine[], owed: readonly BalanceLine[], now: number): string {
  if (!owes.length && !owed.length) return `${name}. you're square.`;
  const parts = [
    ...owes.length ? [`you owe ${list(owes.map((b) => `${b.to} ${formatCents(b.amountCents)}${age(b.since, now)}`))}.`] : [],
    ...owed.map((b) => `${b.from} owes you ${formatCents(b.amountCents)}${age(b.since, now)}.`),
  ];
  return `${name}. ${parts.join(" ")}`;
}

/** The debtor's recent trade, for the 3 to 7 day roast. */
export interface RecentTrade {
  asset: string;
  amountUsd: number;
  dayLabel: string;
}

/**
 * The nudge, by how long it's been:
 *   - under 3 days: "dev. $61 to sam. no rush. there's a little rush."
 *   - 3 to 7 days, after a call since the tab opened: "dev. you found $20 for nvda tuesday. sam's still waiting on $61."
 *   - 3 to 7 days: "dev. $61 to sam, 5 days now."
 *   - over 7 days: "dev. $61 to sam, 9 days. that's not a tab anymore, that's a position."
 */
export function nudgeLine(debtor: string, creditor: string, amountCents: bigint, since: number, now: number, trade?: RecentTrade | null): string {
  const days = daysSince(since, now);
  const owed = formatCents(amountCents);
  if (days < 3) return `${debtor}. ${owed} to ${creditor}. no rush. there's a little rush.`;
  if (days > 7) return `${debtor}. ${owed} to ${creditor}, ${days} days. that's not a tab anymore, that's a position.`;
  if (trade && trade.amountUsd > 0) {
    const found = formatCents(BigInt(Math.round(trade.amountUsd * 100)));
    return `${debtor}. you found ${found} for ${trade.asset.toLowerCase()} ${trade.dayLabel}. ${creditor}'s still waiting on ${owed}.`;
  }
  return `${debtor}. ${owed} to ${creditor}, ${days} days now.`;
}

/** "maya's square with sam." / "maya's down to $11 with sam." */
const settled = (debtor: string, creditor: string, remainingCents: bigint) =>
  remainingCents > 0n ? `${debtor}'s down to ${formatCents(remainingCents)} with ${creditor}.` : `${debtor}'s square with ${creditor}.`;

/** The rails a debtor may name: "on venmo". */
const railWords = (rail: string | undefined) => (rail ? `, on ${rail}` : "");

export const tabLines = {
  firstTab: "i keep the tab. you pay each other.",
  waysMismatch: (totalCents: bigint) => `who's in? say split ${formatCents(totalCents).slice(1)} with and the names.`,
  alreadyNudged: (debtor: string) => `already nudged ${debtor} today.`,
  square: (debtor: string) => `${debtor}'s square. nudge someone who owes.`,
  /** "maya says $21 to sam, on venmo. sam, 👍 if it landed." */
  claim: (debtor: string, creditor: string, amountCents: bigint, rail?: string) =>
    `${debtor} says ${formatCents(amountCents)} to ${creditor}${railWords(rail)}. ${creditor}, 👍 if it landed.`,
  /** "maya's square with sam." / "maya's down to $11 with sam." */
  settled,
  /** "maya, $21 to sam from your bluff wallet. 👍 to send." / "maya, $20 to sam for coffee from your bluff wallet. 👍 to send." */
  payReadback: (payer: string, payee: string, amountCents: bigint, label?: string) =>
    `${payer}, ${formatCents(amountCents)} to ${payee}${label ? ` for ${label}` : ""} from your bluff wallet. 👍 to send.`,
  /**
   * "paper mode. no real money moves.\nmaya, $21 to sam. 👍 or say confirm 3f2a9c to send." The paper line stands
   * alone, so a surface that drops "paper mode." lines (the /demo chat) still shows the readback.
   */
  demoReadback: (payer: string, payee: string, amountCents: bigint, code: string, label?: string) =>
    `paper mode. no real money moves.\n${payer}, ${formatCents(amountCents)} to ${payee}${label ? ` for ${label}` : ""}.`
    + ` 👍 or say confirm ${code} to send.`,
  /** A tab paid on chain and final: "paid. $21 usdc, maya to sam, on chain. maya's square with sam." */
  paidOnChain: (payer: string, payee: string, amountCents: bigint, remainingCents: bigint) =>
    `paid. ${formatCents(amountCents)} usdc, ${payer} to ${payee}, on chain. ${settled(payer, payee, remainingCents)}`,
  /** A payment that finalized after its "waiting on solana" line: the same words as one final at once. */
  finalizedOnChain: (
    payer: string, payee: string, amountCents: bigint, purpose: "tab" | "send", label: string | undefined, remainingCents: bigint,
  ): string => (purpose === "send"
    ? tabLines.sent(payer, payee, amountCents, label, true)
    : tabLines.paidOnChain(payer, payee, amountCents, remainingCents)),
  /** A direct send, final: "sent. $20 usdc, maya to sam, on chain. for coffee." On paper: "sent. $20, maya to sam." */
  sent: (payer: string, payee: string, amountCents: bigint, label: string | undefined, onChain: boolean) =>
    `sent. ${formatCents(amountCents)}${onChain ? " usdc" : ""}, ${payer} to ${payee}${onChain ? ", on chain" : ""}.${label ? ` for ${label}.` : ""}`,
  /** Signed and sent, not final yet: "sent. $21 usdc, maya to sam. waiting on solana to finalize." */
  finalizing: (payer: string, payee: string, amountCents: bigint) =>
    `sent. ${formatCents(amountCents)} usdc, ${payer} to ${payee}. waiting on solana to finalize.`,
  /** The payer has no Bluff wallet: the setup line, then the link the loop gives them. */
  walletSetup: {
    setup: "you need a bluff wallet first. fund it once for trades, splits, and sending.",
    sentLink: "you need a bluff wallet first. sent you the link.",
    textFirst: "you need a bluff wallet first. text me, then ask again.",
  },
  /** The payer's wallet exists but is paused, before or at the 👍. */
  paused: "your bluff wallet's paused. unpause it in setup first.",
  /** "sam's bluff wallet is paused. they need to unpause it first." */
  payeePaused: (payee: string) => `${payee}'s bluff wallet is paused. they need to unpause it first.`,
  /** The payee has no USDC account yet, and the payer's wallet can't cover the account's rent. */
  notEnoughSol: "not enough sol in your bluff wallet for the recipient account.",
  /** The payee has no Bluff wallet: a tab can still be paid off-app; a send can't go anywhere. */
  payeeNoWallet: (payee: string, send: boolean) => send
    ? `${payee}'s got no bluff wallet yet. tell ${payee} to set up first.`
    : `${payee}'s got no bluff wallet yet. pay ${payee} off-app, then say paid ${payee}.`,
  liveOff: (payee: string, send: boolean) => send
    ? "on-chain sends aren't enabled on this server yet."
    : `on-chain sends aren't enabled on this server yet. pay ${payee} off-app, then say paid ${payee}.`,
  /** "that's over the $500 single-send limit." */
  overLimit: (limitCents: bigint) => `that's over the ${formatCents(limitCents)} single-send limit.`,
  notEnough: "not enough usdc in your bluff wallet.",
  /** The tab moved between the readback and the 👍. */
  tabChanged: (payee: string) => `that tab changed. say pay ${payee} again.`,
  expired: "that one expired. ask again.",
  /**
   * The relay's answer was unclear, so it may or may not have landed: never "try again" blind. A tab points at "tabs";
   * a send has no tab to check.
   */
  relayFailed: (send: boolean) => send
    ? "solana didn't confirm that one. check before you try again."
    : "solana didn't confirm that one. check tabs before you pay again.",
  /** "that's more than maya owes. it's $21." */
  overOwed: (debtor: string, owedCents: bigint) => `that's more than ${debtor} owes. it's ${formatCents(owedCents)}.`,
  owesNothing: (debtor: string, creditor: string) => `${debtor} doesn't owe ${creditor} anything.`,
  youOweNothing: (creditor: string) => `you don't owe ${creditor} anything.`,
  inFlight: "a payment on that's already in flight. give it a minute.",
  /** "dropped. $84 for dinner's off the tab." */
  dropped: (totalCents: bigint, label: string | undefined) => `dropped. ${bill(totalCents, label)}'s off the tab.`,
  onlyPayer: (payer: string) => `only ${payer} can drop that one.`,
  tooLateSettled: "too late to drop that one — part of it's already settled.",
  tooOld: "that one's over a day old. settle up instead.",
  nothingToDrop: "nothing of yours to drop.",
  /** "maya says no. sam, fix it or say undo." */
  disputed: (member: string, payer: string) => `${member} says no. ${payer}, fix it or say undo.`,
  unknownName: (word: string) => `who's ${word}? name someone in this chat.`,
  /** An "@username" nobody here has: never repeated, since it's raw text from the chat. */
  unknownMention: "who's that? name someone in this chat.",
  /** "which maya? maya …1234 or maya …5678." */
  ambiguous: (word: string, names: readonly string[]) =>
    `which ${word}? ${names.slice(0, -1).join(", ")} or ${names.at(-1)}.`,
  selfOnly: "that's just you. keep it.",
  rawAddress: "no raw addresses. name someone in this chat.",
  typo: "say it again with the amount.",
  /** "that's $90 on an $84 bill." */
  overTotal: (sumCents: bigint, totalCents: bigint) => {
    const total = formatCents(totalCents);
    return `that's ${formatCents(sumCents)} on ${anBefore(totalCents) ? "an" : "a"} ${total} bill.`;
  },
  /** "those add up to 90%. make it 100." */
  percentOff: (basisPoints: number) => `those add up to ${basisPoints / 100}%. make it 100.`,
  noConfirm: "no payment waiting by that code.",
} as const;
