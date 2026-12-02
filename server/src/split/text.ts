import { formatMoney } from "../basket/money.ts";
import { allocate, unresolved } from "./split.ts";
import type { Split } from "./types.ts";

export const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const maxName = 24;

// Emoji, flags, keycaps, variation selectors and letterlike symbols (ℹ, ™, №). They go before NFKC, which would
// otherwise turn ℹ into an i and ™ into "tm".
const symbols = /[\u2100-\u214F\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3\u200D\uFE00-\uFE0F\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

// Names and labels come from members and receipts. In Bluff's lines only letters (each with the combining marks on it),
// spaces, apostrophes and hyphens survive: no digits, currency, emoji, flags, keycaps, symbols or stray marks, so a name
// like "PAY $999" can't put an amount in a reply. NFKC first, so fullwidth and ligature letters read as letters.
// Lowercase, whitespace collapsed.
export function clean(text: string): string {
  const kept = text.replace(symbols, "").normalize("NFKC").toLowerCase().match(/\p{L}\p{M}*|[\s'’-]/gu) ?? [];
  return kept.join("").replaceAll("’", "'").replace(/\s+/g, " ").trim().normalize("NFC");
}

// A name as code compares it: the whole name, NFKC and lowercase, digits kept, so "maya" is not "Maya2". Emoji and
// symbols go, so "dev 🔥" is "dev".
export function nameKey(name: string): string {
  const kept = name.replace(symbols, "").normalize("NFKC").toLowerCase().match(/\p{L}\p{M}*|\p{N}|[\s'’-]/gu) ?? [];
  return kept.join("").replaceAll("’", "'").replace(/\s+/g, " ").trim().normalize("NFC");
}

function nameOf(names: ReadonlyMap<string, string>, memberId: string): string {
  return cleanName(names.get(memberId) ?? "") || "someone";
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

// Capped by what a reader sees as characters, so a letter never loses its accent at the cut.
function cleanName(name: string): string {
  return Array.from(graphemes.segment(clean(name)), (part) => part.segment).slice(0, maxName).join("").trim();
}

function itemName(split: Split, itemId: string): string {
  const item = split.items.find((candidate) => candidate.id === itemId);
  if (!item) throw new RangeError("No such item");
  const same = split.items.filter((candidate) => clean(candidate.label) === clean(item.label));
  const ordinal = ordinals[same.indexOf(item)];
  const label = clean(item.label) || "item";
  return same.length > 1 && ordinal ? `${ordinal} ${label}` : label;
}

// "$184 at the thai place. $46 each. sam's covered." Only for a split with nothing open or unclaimed. The shares are
// computed here from the split as it is now.
export function summaryText(split: Split, names: ReadonlyMap<string, string>): string {
  const allocation = allocate(split);
  if (unresolved(split, allocation)) throw new Error("The split still has open seats or unclaimed items");
  const merchant = split.merchant ? clean(split.merchant) : "";
  const head = merchant ? `${formatMoney(split.total)} at ${merchant}.` : `${formatMoney(split.total)}.`;
  const owing = allocation.shares.filter((share) => share.memberId !== split.payerId && share.amount > 0n);
  const covered = allocation.shares.some((share) => share.memberId === split.payerId && share.amount > 0n)
    ? ` ${nameOf(names, split.payerId)}'s covered.` : "";
  if (owing.length === 0) return `${head} nobody owes anything.`;
  const amounts = new Set(owing.map((share) => share.amount));
  const body = amounts.size === 1
    ? `${formatMoney(owing[0]?.amount ?? 0n)} each.`
    : `${owing.map((share) => `${nameOf(names, share.memberId)} ${formatMoney(share.amount)}`).join(", ")}.`;
  return `${head} ${body}${covered}`;
}

// What the bill was for, as Bluff says it: " at harbor grill" for a receipt's merchant, " for dinner" for what the chat
// named, or nothing.
function expense(split: Split, preposition: boolean): string {
  const merchant = split.merchant ? clean(split.merchant) : "";
  const label = split.label ? clean(split.label) : "";
  if (merchant) return ` ${preposition ? "at " : "for "}${merchant}`;
  return label ? ` for ${label}` : "";
}

// The readback Bluff posts before any money moves, for the payer to confirm. Every number is from code and every name
// from Bluff's member record, and it names everyone in the split:
// "$184 at the thai place. sam paid. sam, maya, dev, jo. $46 each. sam, 👍 if that's right."
// An itemised split, or an even one whose cents don't divide, lists who owes what instead of "each".
export function readbackText(split: Split, names: ReadonlyMap<string, string>): string {
  const allocation = allocate(split);
  if (unresolved(split, allocation)) throw new Error("The split still has open seats or unclaimed items");
  const payer = nameOf(names, split.payerId);
  const parts = [`${formatMoney(split.total)}${expense(split, true)}.`, `${payer} paid.`,
    `${split.memberIds.map((memberId) => nameOf(names, memberId)).join(", ")}.`];
  const owing = allocation.shares.filter((share) => share.memberId !== split.payerId && share.amount > 0n);
  const amounts = new Set(allocation.shares.map((share) => share.amount));
  if (owing.length === 0) parts.push("nobody owes anything.");
  else if (split.mode === "even" && amounts.size === 1) parts.push(`${formatMoney(owing[0]?.amount ?? 0n)} each.`);
  else parts.push(`${owing.map((share) => `${nameOf(names, share.memberId)} ${formatMoney(share.amount)}`).join(", ")}.`);
  return [...parts, `${payer}, 👍 if that's right.`].join(" ");
}

// A member's own line, naming who they pay and what for. With a Bluff wallet they confirm it in the chat:
// "maya, you're $46 to sam for the thai place. 👍 to pay." Without one it carries the Solana Pay link:
// "dev, you're $46 to sam for the thai place. tap to pay."
export function requestText(
  split: Split,
  names: ReadonlyMap<string, string>,
  request: { memberId: string; amount: bigint; inChat: boolean },
): string {
  const member = cleanName(names.get(request.memberId) ?? "") || "you";
  return `${member}, you're ${formatMoney(request.amount)} to ${nameOf(names, split.payerId)}${expense(split, false)}. `
    + `${request.inChat ? "👍" : "tap"} to pay.`;
}

// What Bluff asks while the split is still open: "who had the second beer", or "who else was in". Counted, like the
// check on requests: a free item no one claimed is still asked about.
export function askText(split: Split): string | undefined {
  const [itemId] = allocate(split).unclaimedItemIds;
  if (itemId !== undefined) return `who had the ${itemName(split, itemId)}`;
  return split.openSeats > 0 ? "who else was in" : undefined;
}

export function unreadableText(): string {
  return "can't read that receipt. what was the total";
}

// When a split's payer isn't said ("i paid", "sam paid").
export function whoPaidText(): string {
  return "who paid";
}

// When the message has more than one amount that could be the bill.
export function whichAmountText(): string {
  return "which one's the bill";
}

// When a change comes after money is out: a share is paid, or a Solana Pay link was sent.
export function splitClosedText(): string {
  return "that one's out already. start a new split.";
}

// When a claim could be more than one item.
export function whichItemText(): string {
  return "which one";
}

// When someone restates the total of a split read from a receipt.
export function receiptTotalText(): string {
  return "that total's off the receipt. send a new photo, or say the bill and i'll split that.";
}

// After a chat bill is restated with a fixed tip, which stays as it was: "the $20 tip stays."
export function tipKeptText(split: Split): string | undefined {
  return split.tip > 0n && split.tipBps === null ? `the ${formatMoney(split.tip)} tip stays.` : undefined;
}
