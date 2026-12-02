import { formatMoney } from "../basket/money.ts";
import type { Allocation, Split } from "./types.ts";

const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];

// Bluff's voice: lowercase, no "!", no emoji. Names and labels come from members and receipts, so they're cleaned too.
function plain(text: string): string {
  return text.replace(/[!\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function nameOf(names: ReadonlyMap<string, string>, memberId: string): string {
  return plain(names.get(memberId) ?? "") || "someone";
}

function itemName(split: Split, itemId: string): string {
  const item = split.items.find((candidate) => candidate.id === itemId);
  if (!item) throw new RangeError("No such item");
  const same = split.items.filter((candidate) => plain(candidate.label) === plain(item.label));
  const ordinal = ordinals[same.indexOf(item)];
  return same.length > 1 && ordinal ? `${ordinal} ${plain(item.label)}` : plain(item.label);
}

// "$184 at the thai place. $46 each. sam's covered." Only for a split with nothing unassigned.
export function summaryText(split: Split, allocation: Allocation, names: ReadonlyMap<string, string>): string {
  if (allocation.unassigned !== 0n) throw new Error("The split still has unassigned items or seats");
  const head = split.merchant ? `${formatMoney(split.total)} at ${plain(split.merchant)}.` : `${formatMoney(split.total)}.`;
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
  return `${plain(name) || "you"}, you're ${formatMoney(amount)}. tap to pay.`;
}

// What Bluff asks while something is still unassigned: "who had the second beer", or "who else was in".
export function askText(split: Split, allocation: Allocation): string | undefined {
  const [itemId] = allocation.unclaimedItemIds;
  if (itemId !== undefined) return `who had the ${itemName(split, itemId)}`;
  return allocation.unassigned === 0n ? undefined : "who else was in";
}

export function unreadableText(): string {
  return "can't read that receipt. what was the total";
}
