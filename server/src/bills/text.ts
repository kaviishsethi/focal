import { formatMoney } from "../basket/money.ts";
import type { Bill, MemberRecord } from "./types.ts";

// Bluff's lines for a bill, posted as replies to the bill's sourceMessageId so everyone sees what it is about next to
// every number Bluff computed.

const maxName = 24;

// Emoji, flags, keycaps, variation selectors and letterlike symbols (ℹ, ™, №). They go before NFKC, which would
// otherwise turn ℹ into an i and ™ into "tm".
const symbols = /[\u2100-\u214F\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3\u200D\uFE00-\uFE0F\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

// Names and labels come from members. In Bluff's lines only letters (each with the combining marks on it),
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

// The debtor's own line, naming them and who they pay, posted as a reply to bill.sourceMessageId. Two members whose
// names read the same are said with the end of their handle. With a Bluff wallet they confirm it in the chat: "maya,
// you're $120 to sam. 👍 to pay." Without one it carries the Solana Pay link: "dev, you're $120 to sam. tap to pay."
export function requestText(
  bill: Bill,
  members: ReadonlyMap<string, MemberRecord>,
  request: { memberId: string; amount: bigint; inChat: boolean },
): string {
  const nameOf = namesOf(members);
  return `${nameOf(request.memberId)}, you're ${formatMoney(request.amount)} to ${nameOf(bill.payerId)}. `
    + `${request.inChat ? "👍" : "tap"} to pay.`;
}
