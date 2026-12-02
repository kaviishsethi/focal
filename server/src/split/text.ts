import { formatMoney } from "../basket/money.ts";
import { allocate, unresolved } from "./split.ts";
import type { Split } from "./types.ts";

const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const maxName = 24;

// Names and labels come from members and receipts. In Bluff's lines only letters, spaces, apostrophes and hyphens
// survive: no digits, currency, emoji, flags or keycaps, so a name like "PAY $999" can't put an amount in a reply.
// Lowercase, whitespace collapsed.
export function clean(text: string): string {
  return text.normalize("NFC").replace(/[^\p{L}\s'’-]/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function nameOf(names: ReadonlyMap<string, string>, memberId: string): string {
  return cleanName(names.get(memberId) ?? "") || "someone";
}

function cleanName(name: string): string {
  return Array.from(clean(name)).slice(0, maxName).join("").trim();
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

// "maya, you're $52.30. tap to pay."
export function requestText(name: string, amount: bigint): string {
  return `${cleanName(name) || "you"}, you're ${formatMoney(amount)}. tap to pay.`;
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
