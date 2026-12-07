// The group's tab, as chat words: splits, IOUs, balances, nudges, payments, sends, undo and disputes. Deterministic, one line
// only, no model. Names stay raw words here: the loop resolves them against the group's roster and fails closed on
// anything it can't place; an "@name" keeps its "@", since it's a Telegram username, never a display name. A line that
// isn't clearly about the tab is null, so it stays chat: "nvda split 3:1",
// "i paid $120 for nvda", "settle it", "pay attention" and "send it" never reach the tab.
import { TAB_TYPO_GUARD_CENTS } from "../ledger/index.ts";

/** A value written after a name: "sam 30", "sam x2", "sam 50%". */
export type TabValue =
  | { kind: "cents"; cents: bigint }
  | { kind: "weight"; weight: number }
  | { kind: "percent"; basisPoints: number };

/** A run of name words ("@name" for a username), optionally closed by one value. The loop splits it into people. */
export interface TabEntry {
  words: string[];
  value?: TabValue;
}

export type TabCommand =
  /** "split 84 with sam maya", "split 84: sam 30, maya 25", "i paid 120 with sam x2, maya". */
  | { kind: "split"; amountCents: bigint; label?: string; entries: TabEntry[] }
  /** "split 84 4 ways": the group's recent speakers, read back for the payer's 👍. */
  | { kind: "split_ways"; amountCents: bigint; label?: string; ways: number }
  /** "split 84" with nobody named. */
  | { kind: "split_who"; amountCents: bigint }
  /** "dev owes me 40 for gas". */
  | { kind: "iou"; debtor: string[]; amountCents: bigint; label?: string }
  | { kind: "group_tabs" }
  | { kind: "my_tab" }
  /** "pay sam 21": what the member owes, in USDC from their own Bluff wallet, or paper in the demo. */
  | { kind: "pay"; to: string[]; amountCents?: bigint }
  /** "send sam $20 for coffee" or "send $20 to sam": money from the member's own Bluff wallet, owed or not. */
  | { kind: "send"; to: string[]; amountCents: bigint; label?: string }
  /**
   * The payer's go on Bluff's readback: "confirm <id>" anywhere, or "confirm" / "send it" in reply to it (no id). The
   * loop takes a reply only when it's to a payment waiting on its payer, so "send it" stays chat everywhere else.
   */
  | { kind: "confirm"; id?: string }
  /** "got it" / "received" in reply to a payment claim, or "received <id>". */
  | { kind: "received"; id?: string }
  /** "paid sam 21 on venmo": the debtor's claim, which the creditor confirms. */
  | { kind: "paid_claim"; to: string[]; amountCents?: bigint; rail?: string }
  /** "maya paid me 21": the creditor's word settles it. */
  | { kind: "paid_me"; from: string[]; amountCents?: bigint; rail?: string }
  | { kind: "nudge"; who: string[] }
  | { kind: "undo" }
  | { kind: "dispute" }
  /** An amount over the typo guard. */
  | { kind: "too_big" }
  /** A Solana address typed as a person. */
  | { kind: "raw_address_refusal" };

export interface ParsedTab {
  command: TabCommand;
  /** Said to focal ("focal, …", "@focal …", or the old "bluff" forms) or through "/tab": an unknown name gets an answer, not silence. */
  addressed: boolean;
}

const lineBreak = /[\n\r\v\f\u0085\u2028\u2029]/;
/** "focal, …" or "@focal …" (or the old "bluff" forms): the name itself, never "@focalhelper" or "@bluff_other", who are someone else. */
const addressPrefix = /^@?(?:focal|bluff)[:,]?\s+/iu;
/** "/tab …" or "tab …". A transport takes Bluff's own "@BluffBot" off its command, so "/tab@anyone" is another bot's. */
const tabPrefix = /^\/tab(?:\s+|$)|^tab\s+/iu;
const addressedCommand = /^\/[a-z0-9_]+@/iu;

/** "$84", "84", "84.50", "1,200", "84$". Never "1e3", "-5" or "0". */
const amount = String.raw`\$?(\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.(\d{1,2}))?\$?`;
/** Up to three name words. Lazy, so a rail or amount after it isn't eaten. */
const names = String.raw`(@?[^\s:$,]+(?:\s+@?[^\s:$,]+){0,2}?)`;
/** A label: never starting with a digit, so "split 84 for 4" isn't one. Scrubbed to letters after. */
const label = String.raw`([^\s\d:$][^:$]{0,40}?)`;
const rails = String.raw`(venmo|cash\s*app|cash|zelle|apple\s+cash|apple\s+pay|paypal|revolut|wise|bank(?:\s+transfer)?)`;
const railTail = String.raw`(?:\s+(?:on|via|by|with|through|over|in)?\s*${rails})?`;
const settlementId = String.raw`([a-z0-9][a-z0-9_-]{3,63})`;

/** A name word: letters (and digits after a letter), a handle's digits "…1234", or a username "@maya_k". */
const nameWord = /^(?:(?:…|\.{3})\d{4}|@[\p{L}\p{N}_]{1,32}|[\p{L}][\p{L}\p{N}_.'’-]{0,31})$/u;
/** A Solana address: base58, 32 to 44 characters. */
const base58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Words that make "pay attention", "paid rent" or "he owes me 5" chat, never a person. */
const notNames = new Set([
  "a", "an", "the", "it", "its", "this", "that", "these", "those", "you", "your", "yours", "u", "ur", "him", "her", "his",
  "hers", "them", "they", "their", "he", "she", "we", "us", "our", "my", "mine", "me", "i", "back", "off", "up", "out",
  "down", "for", "to", "attention", "respect", "homage", "tribute", "dues", "rent", "tax", "taxes", "bills", "bill",
  "money", "cash", "now", "later", "what", "who", "someone", "somebody", "anyone", "everyone", "nobody", "everybody",
  "all", "some", "too", "so", "on", "in", "at", "with", "and", "or", "of", "is", "was", "be", "rn", "today", "lol", "lmao",
]);

/** Cents from an amount match's whole and fraction, or null for zero. */
function cents(whole: string, fraction = ""): bigint | null {
  const value = BigInt(whole.replace(/,/g, "")) * 100n + BigInt(fraction.padEnd(2, "0"));
  return value > 0n ? value : null;
}

/** "for dinner @ joe's 2nite" is "dinner joes nite": letters and spaces, 24 at most, so a label never reads as money. */
export function scrubLabel(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const clean = raw.toLowerCase().replace(/[^\p{L}\s]/gu, "").replace(/\s+/g, " ").trim().slice(0, 24).trim();
  return clean || undefined;
}

/** Name words, lowercased, "@" kept; undefined when any isn't a name ("pay attention", "paid rent"). */
function nameWords(raw: string): string[] | undefined {
  const words = raw.trim().split(/\s+/).map((word) => word.toLowerCase());
  if (!words.length || words.some((word) => !nameWord.test(word) || notNames.has(word))) return undefined;
  return words;
}

const hasAddress = (raw: string) => raw.split(/[\s,:]+/).some((word) => base58.test(word.replace(/^@/, "")));

/**
 * A split's people: runs of name words, each closed by a value ("sam 30", "sam x2", "sam 50%") or a comma or "and".
 * Undefined when a token is neither a name nor a value, or the values are of different kinds.
 */
function entries(raw: string): TabEntry[] | undefined {
  const runs = raw.replace(/\s+(?:and|&|\+)\s+/giu, ",").split(",").map((run) => run.trim());
  const out: TabEntry[] = [];
  for (const run of runs) {
    if (!run) return undefined;
    let words: string[] = [];
    for (const token of run.split(/\s+/)) {
      const value = valueOf(token);
      if (value === null) return undefined;
      if (value) {
        if (!words.length) return undefined;
        out.push({ words, value });
        words = [];
        continue;
      }
      const word = token.toLowerCase();
      // "with my parents" is chat; "with me, sam" is the payer.
      if (!nameWord.test(word) || (notNames.has(word) && word !== "me")) return undefined;
      words.push(word);
    }
    if (words.length) out.push({ words });
  }
  const kinds = new Set(out.flatMap((entry) => (entry.value ? [entry.value.kind] : [])));
  return out.length && kinds.size <= 1 ? out : undefined;
}

/** A value token, undefined for a word, null for a malformed number. */
function valueOf(token: string): TabValue | undefined | null {
  const weight = /^(?:[x×](\d{1,2})|(\d{1,2})x)$/iu.exec(token);
  if (weight) {
    const n = Number(weight[1] ?? weight[2]);
    return n > 0 ? { kind: "weight", weight: n } : null;
  }
  const percent = /^(\d{1,3})(?:\.(\d{1,2}))?%$/u.exec(token);
  if (percent) {
    const basisPoints = Number(percent[1]) * 100 + Number((percent[2] ?? "").padEnd(2, "0"));
    return basisPoints > 0 && basisPoints <= 10_000 ? { kind: "percent", basisPoints } : null;
  }
  const money = new RegExp(`^${amount}$`, "u").exec(token);
  if (money) {
    const value = cents(money[1]!, money[2]);
    return value === null ? null : { kind: "cents", cents: value };
  }
  return /^[\d$.,%x×-]+$/iu.test(token) || /\de\d/iu.test(token) ? null : undefined;
}

/** Splits after "split <amount>" (or "i paid <amount>"): who's in, by names, a count or each one's part. */
function splitTail(amountCents: bigint, tail: string, paid: boolean): TabCommand | null {
  const ways = new RegExp(`^(?:\\s+for\\s+${label})?\\s+(\\d{1,2})\\s*(?:ways?|people|of us)(?:\\s+for\\s+${label})?$`, "iu").exec(tail);
  if (ways) {
    const count = Number(ways[2]);
    if (count < 2 || count > 12) return null;
    return { kind: "split_ways", amountCents, ways: count, ...labelled(ways[1] ?? ways[3]) };
  }
  const colon = new RegExp(`^(?:\\s+for\\s+${label})?\\s*:\\s*(.+)$`, "iu").exec(tail);
  if (colon) {
    const people = entries(colon[2]!);
    return people ? { kind: "split", amountCents, entries: people, ...labelled(colon[1]) } : null;
  }
  const withList = new RegExp(`^(?:\\s+for\\s+${label})?\\s+with\\s+(.+?)(?:\\s+for\\s+${label})?$`, "iu").exec(tail);
  if (withList) {
    const people = entries(withList[2]!);
    return people ? { kind: "split", amountCents, entries: people, ...labelled(withList[1] ?? withList[3]) } : null;
  }
  // "i paid $120 for nvda" is chat for the market reader, never a bill.
  if (paid) return null;
  return new RegExp(`^(?:\\s+for\\s+${label})?$`, "iu").test(tail) ? { kind: "split_who", amountCents } : null;
}

const labelled = (raw: string | undefined) => {
  const clean = scrubLabel(raw);
  return clean === undefined ? {} : { label: clean };
};

/** An amount match's cents, or the typo guard's refusal. */
function guarded(whole: string | undefined, fraction: string | undefined): bigint | "too_big" | null | undefined {
  if (whole === undefined) return undefined;
  const value = cents(whole, fraction);
  if (value === null) return null;
  return value > TAB_TYPO_GUARD_CENTS ? "too_big" : value;
}

/** What the words say about the group's tab, without the prefix rules (parseTabCommand). */
function parseBody(body: string, hasReply: boolean, viaTab: boolean): TabCommand | null {
  const said = body.trim().replace(/\s+/g, " ").replace(/[.!?]+$/u, "");
  if (viaTab && said === "") return { kind: "group_tabs" };
  if (/^(?:tabs?|the tab|who owes (?:what|who|whom))$/iu.test(said)) return { kind: "group_tabs" };
  if (/^(?:my tabs?|what do i owe|what i owe|do i owe anything|do i owe anyone)$/iu.test(said)) return { kind: "my_tab" };
  if (/^(?:undo|undo that|drop it)$/iu.test(said)) return { kind: "undo" };
  if (/^(?:not me|wrong|that'?s wrong|that’s wrong)$/iu.test(said)) return hasReply ? { kind: "dispute" } : null;

  const received = new RegExp(`^(?:got it|got it thanks|received|recieved|got the money)(?:\\s+${settlementId})?$`, "iu").exec(said);
  if (received) {
    // "received thanks" is chat: an ID has a digit.
    if (received[1]) return /\d/.test(received[1]) ? { kind: "received", id: received[1] } : null;
    return hasReply ? { kind: "received" } : null;
  }
  const confirm = new RegExp(`^confirm\\s+${settlementId}$`, "iu").exec(said);
  if (confirm) return viaTab || /\d/.test(confirm[1]!) ? { kind: "confirm", id: confirm[1]! } : null;
  if (/^(?:confirm|send it)$/iu.test(said)) return hasReply ? { kind: "confirm" } : null;

  // A typed address in a tab/send line is refused out loud, never read as a name.
  const verb = /^(?:split|i paid|pay|paid|nudge|send|transfer)\s/iu.test(said) || /\s(?:owes me|paid me)\b/iu.test(said);
  if (verb && hasAddress(said)) return { kind: "raw_address_refusal" };

  const split = new RegExp(`^(split|i paid)\\s+${amount}(.*)$`, "iu").exec(said);
  if (split) {
    // The shape first: "i paid $15000 for nvda" is a stock buy, so chat, never a bill too big to log.
    const value = cents(split[2]!, split[3]);
    const command = value === null ? null : splitTail(value, split[4]!, split[1]!.toLowerCase() === "i paid");
    if (!command) return null;
    return value! > TAB_TYPO_GUARD_CENTS ? { kind: "too_big" } : command;
  }

  const iou = new RegExp(`^${names}\\s+owes\\s+me\\s+${amount}(?:\\s+for\\s+${label})?$`, "iu").exec(said);
  if (iou) {
    const debtor = nameWords(iou[1]!);
    const value = guarded(iou[2], iou[3]);
    if (!debtor || value === null) return null;
    if (value === "too_big") return { kind: "too_big" };
    return { kind: "iou", debtor, amountCents: value!, ...labelled(iou[4]) };
  }

  const paidMe = new RegExp(`^${names}\\s+paid\\s+me(?:\\s+back)?(?:\\s+${amount})?${railTail}$`, "iu").exec(said);
  if (paidMe) {
    const from = nameWords(paidMe[1]!);
    const value = guarded(paidMe[2], paidMe[3]);
    if (!from || value === null) return null;
    if (value === "too_big") return { kind: "too_big" };
    return { kind: "paid_me", from, ...value === undefined ? {} : { amountCents: value }, ...railOf(paidMe[4]) };
  }

  const paid = new RegExp(`^paid\\s+${names}(?:\\s+${amount})?${railTail}$`, "iu").exec(said);
  if (paid) {
    const to = nameWords(paid[1]!);
    const value = guarded(paid[2], paid[3]);
    if (!to || value === null) return null;
    if (value === "too_big") return { kind: "too_big" };
    return { kind: "paid_claim", to, ...value === undefined ? {} : { amountCents: value }, ...railOf(paid[4]) };
  }

  const send = sendShape(said);
  if (send) return send;

  const pay = new RegExp(`^pay\\s+${names}(?:\\s+${amount})?$`, "iu").exec(said);
  if (pay) {
    const to = nameWords(pay[1]!);
    const value = guarded(pay[2], pay[3]);
    if (!to || value === null) return null;
    if (value === "too_big") return { kind: "too_big" };
    return { kind: "pay", to, ...value === undefined ? {} : { amountCents: value } };
  }

  const nudge = new RegExp(`^nudge\\s+${names}$`, "iu").exec(said);
  if (nudge) {
    const who = nameWords(nudge[1]!);
    return who ? { kind: "nudge", who } : null;
  }
  return null;
}

const sendTail = String.raw`(?:\s+for\s+${label})?$`;
/** "send sam $20 [for coffee]" and "send $20 to sam [for coffee]". */
const sendToFirst = new RegExp(`^send\\s+${names}\\s+${amount}${sendTail}`, "iu");
const sendAmountFirst = new RegExp(`^send\\s+${amount}\\s+to\\s+${names}${sendTail}`, "iu");

/**
 * A send, by either shape. The amount is required, so "send it" and "send help" are chat; a name slot holding an
 * address is refused out loud; anything else not a name ("send 20 to nobody", "send it 20") is chat.
 */
function sendShape(said: string): TabCommand | null {
  const first = sendToFirst.exec(said);
  const match = first ? { who: first[1]!, whole: first[2]!, fraction: first[3], label: first[4] } : (() => {
    const second = sendAmountFirst.exec(said);
    return second && { who: second[3]!, whole: second[1]!, fraction: second[2], label: second[4] };
  })();
  if (!match) return null;
  if (hasAddress(match.who)) return { kind: "raw_address_refusal" };
  const to = nameWords(match.who);
  const value = guarded(match.whole, match.fraction);
  if (!to || value === null || value === undefined) return null;
  if (value === "too_big") return { kind: "too_big" };
  return { kind: "send", to, amountCents: value, ...labelled(match.label) };
}

const railOf = (raw: string | undefined) => (raw === undefined ? {} : { rail: raw.toLowerCase().replace(/\s+/g, " ") });

/**
 * A tab command, or null for chat. One line only. "focal, …", "@focal …" (or "bluff" for either), "/tab …" and "tab …" lead in and mark it
 * addressed. "/tab@AnyBot …" is null: a transport takes Bluff's own name off its command, so what's left is another's. `hasReply`: the message replies to another, which "not me" and "got it" need.
 */
export function parseTabCommand(text: string, { hasReply = false }: { hasReply?: boolean } = {}): ParsedTab | null {
  if (lineBreak.test(text)) return null;
  let body = text.trim();
  if (addressedCommand.test(body)) return null;
  let addressed = false;
  if (addressPrefix.test(body)) {
    body = body.replace(addressPrefix, "");
    addressed = true;
  } else if (/^@?(?:focal|bluff)\w*[:,]?$/iu.test(body)) {
    return null;
  }
  let viaTab = false;
  if (tabPrefix.test(body)) {
    body = body.replace(tabPrefix, "");
    viaTab = true;
    addressed = true;
  }
  const command = parseBody(body, hasReply, viaTab);
  return command && { command, addressed };
}

/** Whether a line is a tab command, so the belief reader never reads a bill as a take. */
export function isTabCommand(text: string, opts?: { hasReply?: boolean }): boolean {
  return parseTabCommand(text, opts) !== null;
}
