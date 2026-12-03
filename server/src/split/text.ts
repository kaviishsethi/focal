import { formatMoney } from "../basket/money.ts";
import { allocate, unresolved } from "./split.ts";
import type { MemberRecord, Split } from "./types.ts";

// Bluff's lines for a split. They never say what the chat said the bill was for, or who it said paid: a receipt's
// merchant is the only label. The chat layer posts the readback and every share line as a reply to the split's
// sourceMessageId (the message the amount came from, the receipt's message, or the payer's correction), so everyone
// sees the exact words the bill came from next to every number Bluff computed.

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

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

// Capped by what a reader sees as characters, so a letter never loses its accent at the cut.
function cleanName(name: string): string {
  return Array.from(graphemes.segment(clean(name)), (part) => part.segment).slice(0, maxName).join("").trim();
}

// The last four digits of a phone handle, or the last four letters and digits before the @ of an email one.
function handleTail(handle: string): string {
  const digits = handle.replace(/\D/g, "");
  const local = handle.toLowerCase().split("@")[0]?.replace(/[^a-z0-9]/g, "") ?? "";
  return (digits.length >= 4 ? digits : local).slice(-4);
}

// Every name as Bluff says it, from Bluff's record of the group's members only. Two members whose names read the same
// are each said with the end of their handle, "maya …1234", so a line always shows who pays whom. Names that still
// read the same can't be said apart, and nothing is rendered.
function namesOf(members: ReadonlyMap<string, MemberRecord>): (memberId: string) => string {
  const plain = new Map([...members].map(([memberId, member]) => [memberId, cleanName(member.name) || "someone"]));
  const counts = new Map<string, number>();
  for (const name of plain.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  const said = new Map([...plain].map(([memberId, name]) => {
    const tail = handleTail(members.get(memberId)?.handle ?? "");
    return [memberId, counts.get(name) === 1 ? name : `${name} …${tail}`];
  }));
  if (new Set(said.values()).size !== said.size || [...said.values()].some((name) => name.endsWith("…"))) {
    throw new Error("Two members of the group can't be told apart");
  }
  return (memberId) => said.get(memberId) ?? "someone";
}

function itemName(split: Split, itemId: string): string {
  const item = split.items.find((candidate) => candidate.id === itemId);
  if (!item) throw new RangeError("No such item");
  const same = split.items.filter((candidate) => clean(candidate.label) === clean(item.label));
  const ordinal = ordinals[same.indexOf(item)];
  const label = clean(item.label) || "item";
  return same.length > 1 && ordinal ? `${ordinal} ${label}` : label;
}

// "$184 at harbor grill. $46 each. sam's covered." Only for a split with nothing open or unclaimed. The shares are
// computed here from the split as it is now.
export function summaryText(split: Split, members: ReadonlyMap<string, MemberRecord>): string {
  const nameOf = namesOf(members);
  const allocation = allocate(split);
  if (unresolved(split, allocation)) throw new Error("The split still has open seats or unclaimed items");
  const merchant = split.merchant ? clean(split.merchant) : "";
  const head = merchant ? `${formatMoney(split.total)} at ${merchant}.` : `${formatMoney(split.total)}.`;
  const owing = allocation.shares.filter((share) => share.memberId !== split.payerId && share.amount > 0n);
  const covered = allocation.shares.some((share) => share.memberId === split.payerId && share.amount > 0n)
    ? ` ${nameOf(split.payerId)}'s covered.` : "";
  if (owing.length === 0) return `${head} nobody owes anything.`;
  const amounts = new Set(owing.map((share) => share.amount));
  const body = amounts.size === 1
    ? `${formatMoney(owing[0]?.amount ?? 0n)} each.`
    : `${owing.map((share) => `${nameOf(share.memberId)} ${formatMoney(share.amount)}`).join(", ")}.`;
  return `${head} ${body}${covered}`;
}

// The readback Bluff posts before any money moves, for the payer to confirm, as a reply to split.sourceMessageId. Every
// number is from code and every name from Bluff's member record, and it names everyone in the split. `members` is that
// record for the whole group: "$184. sam paid. sam, maya, dev, jo. $46 each. sam, 👍 if that's right.", or with a
// receipt's merchant, "$184 at harbor grill. sam paid. …". An itemised split, or an even one whose cents don't divide,
// lists who owes what instead of "each".
export function readbackText(split: Split, members: ReadonlyMap<string, MemberRecord>): string {
  const nameOf = namesOf(members);
  const allocation = allocate(split);
  if (unresolved(split, allocation)) throw new Error("The split still has open seats or unclaimed items");
  const payer = nameOf(split.payerId);
  const merchant = split.merchant ? clean(split.merchant) : "";
  const parts = [`${formatMoney(split.total)}${merchant ? ` at ${merchant}` : ""}.`, `${payer} paid.`,
    `${split.memberIds.map((memberId) => nameOf(memberId)).join(", ")}.`];
  const owing = allocation.shares.filter((share) => share.memberId !== split.payerId && share.amount > 0n);
  const amounts = new Set(allocation.shares.map((share) => share.amount));
  if (owing.length === 0) parts.push("nobody owes anything.");
  else if (split.mode === "even" && amounts.size === 1) parts.push(`${formatMoney(owing[0]?.amount ?? 0n)} each.`);
  else parts.push(`${owing.map((share) => `${nameOf(share.memberId)} ${formatMoney(share.amount)}`).join(", ")}.`);
  return [...parts, `${payer}, 👍 if that's right.`].join(" ");
}

// A member's own line, naming them and who they pay, posted as a reply to split.sourceMessageId like the readback.
// Both names are said as in the readback, the end of a handle included. With a Bluff wallet they confirm it in the
// chat: "maya, you're $46 to sam. 👍 to pay." Without one it carries the Solana Pay link: "dev, you're $46 to sam. tap
// to pay."
export function requestText(
  split: Split,
  members: ReadonlyMap<string, MemberRecord>,
  request: { memberId: string; amount: bigint; inChat: boolean },
): string {
  const nameOf = namesOf(members);
  return `${nameOf(request.memberId)}, you're ${formatMoney(request.amount)} to ${nameOf(split.payerId)}. `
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

// When a message says someone other than its author paid ("sam paid", "maya covered it"), or a correction names another
// payer. Bluff starts nothing; whoever paid says the amount themselves, and becomes the payer by saying it: "sam, if you
// paid, say the amount and i'll split it." `paidBy` is null when the name isn't exactly one member of the group.
export function otherPayerText(paidBy: string | null, members: ReadonlyMap<string, MemberRecord>): string {
  return paidBy !== null && members.has(paidBy)
    ? `${namesOf(members)(paidBy)}, if you paid, say the amount and i'll split it.`
    : "whoever paid, say the amount and i'll split it.";
}

// When the message has more than one amount that could be the bill.
export function whichAmountText(): string {
  return "which one's the bill";
}

// When a name in a split is more than one member's and the words can't tell which: "which maya? maya …1111 or maya
// …2222." Each is said as in the readback, the end of a handle included.
export function whichMemberText(memberIds: readonly string[], members: ReadonlyMap<string, MemberRecord>): string {
  const nameOf = namesOf(members);
  const said = memberIds.filter((memberId) => members.has(memberId)).map(nameOf);
  const name = cleanName(members.get(memberIds[0] ?? "")?.name ?? "") || "one";
  const last = said.at(-1);
  return said.length < 2 || last === undefined ? `which ${name}?` : `which ${name}? ${said.slice(0, -1).join(", ")} or ${last}.`;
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
