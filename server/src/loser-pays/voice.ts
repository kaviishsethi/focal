import { formatMoney } from "../basket/money.ts";
import { cleanChatText } from "../basket/render.ts";
import { clean } from "../bills/text.ts";
import type { MemberRecord } from "../bills/types.ts";
import { civilDay } from "./parse.ts";
import type { LoserPaysWager, WagerSettlement } from "./types.ts";

// Bluff's lines for loser pays: lowercase, deadpan, no exclamation marks, every number, date and name from code. Names
// come from Bluff's record of the group only, said as in a bill's lines: two members whose names read the same are
// each told apart by the end of their handle, "maya …5678".

type Members = ReadonlyMap<string, MemberRecord>;

const maxName = 24;
const weekdayNames = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function handleTail(handle: string): string {
  const digits = handle.replace(/\D/g, "");
  const local = handle.toLowerCase().split("@")[0]?.replace(/[^a-z0-9]/g, "") ?? "";
  return (digits.length >= 4 ? digits : local).slice(-4);
}

function namer(members: Members): (handle: string) => string {
  const plain = new Map([...members].map(([handle, member]) => [handle, clean(member.name).slice(0, maxName).trim() || "someone"]));
  const counts = new Map<string, number>();
  for (const name of plain.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  return (handle) => {
    const name = plain.get(handle) ?? "someone";
    return (counts.get(name) ?? 0) > 1 ? `${name} …${handleTail(handle)}` : name;
  };
}

// "$100,000", "$140.50", "$0.0012": a price as code has it, every digit down to the micro-dollar that carries one.
export function formatPrice(micro: bigint): string {
  const whole = (micro / 1_000_000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = (micro % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return fraction === "" ? `$${whole}` : `$${whole}.${fraction.padEnd(2, "0")}`;
}

// "fri dec 4": the day a deadline ends.
function dayOf(deadline: number): string {
  const at = new Date(civilDay(deadline - 1));
  return `${weekdayNames[at.getUTCDay()]} ${monthNames[at.getUTCMonth()]} ${at.getUTCDate()}`;
}

// A market's title as the venue wrote it, digits kept ("25 bps decrease"): no emoji, quotes or "!", cut at a word
// boundary near 40 characters.
function title(text: string): string {
  const tidy = cleanChatText(text).replace(/["“”?]/g, "").replace(/\s+/g, " ").trim();
  if (tidy.length <= 40) return tidy || "that market";
  const head = tidy.slice(0, 41);
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : head.slice(0, 40)).trim();
}

// "the first live mark after fri dec 4": when an above/below or offer-card wager is decided. The engine reads the first
// fresh mark at or after the deadline, not a close at midnight, so the line promises that and nothing else.
function firstMarkAfter(deadline: number): string {
  return `the first live mark after ${dayOf(deadline)}`;
}

// What has to be true, and the words for "if it is".
function conditionText(wager: LoserPaysWager): { claim: string; ifSo: string } {
  const { condition } = wager;
  const end = `the end of ${dayOf(wager.deadline)}`;
  const mark = firstMarkAfter(wager.deadline);
  switch (condition.kind) {
    case "price_target": {
      const asset = condition.symbol.toLowerCase();
      const target = formatPrice(condition.target);
      if (condition.test === "above") return { claim: `${asset} above ${target} on ${mark}`, ifSo: "if it is" };
      if (condition.test === "below") return { claim: `${asset} below ${target} on ${mark}`, ifSo: "if it is" };
      const way = condition.test === "hit_up" ? "or more" : "or less";
      return { claim: `${asset} at ${target} ${way} before ${end}`, ifSo: "if it gets there" };
    }
    case "offer_card": {
      const asset = condition.symbol.toLowerCase();
      const side = condition.direction === "up" ? "above" : "below";
      return { claim: `${asset} ${side} ${formatPrice(condition.startMark)}, where it is now, on ${mark}`, ifSo: "if it is" };
    }
    case "event_market":
      return { claim: `“${title(condition.title)}” resolving ${condition.outcome}`, ifSo: "if it does" };
  }
}

function bill(wager: Pick<LoserPaysWager, "description" | "amount">): string {
  const what = wager.description ? clean(wager.description) : "";
  return what ? `${what}, ${formatMoney(wager.amount)}` : formatMoney(wager.amount);
}

// The readback both parties confirm, a reply to the line it came from: "btc above $100,000 on the first live mark after
// fri dec 4. if it is, maya buys dinner, $120. if not, sam does. sam, maya: 👍 to lock it."
export function wagerReadbackLine(wager: LoserPaysWager, members: Members): string {
  const nameOf = namer(members);
  const { claim, ifSo } = conditionText(wager);
  return `${claim}. ${ifSo}, ${nameOf(wager.ifTrueLoserHandle)} buys ${bill(wager)}. if not, ${nameOf(wager.ifFalseLoserHandle)} does. `
    + `${nameOf(wager.proposerHandle)}, ${nameOf(wager.opponentHandle)}: 👍 to lock it.`;
}

// After one party confirmed: "waiting on maya."
export function wagerWaitingLine(wager: LoserPaysWager, members: Members): string {
  const nameOf = namer(members);
  const waiting = [
    ...(wager.proposerConfirmedAt === null ? [wager.proposerHandle] : []),
    ...(wager.opponentConfirmedAt === null ? [wager.opponentHandle] : []),
  ].map(nameOf);
  return waiting.length ? `waiting on ${waiting.join(" and ")}.` : wagerLockedLine(wager);
}

// Both confirmed: "locked. i'll call it on the first live mark after fri dec 4."
export function wagerLockedLine(wager: LoserPaysWager): string {
  const { condition } = wager;
  if (condition.kind === "event_market") return "locked. i'll call it when it resolves.";
  const mark = firstMarkAfter(wager.deadline);
  if (condition.kind === "price_target" && (condition.test === "hit_up" || condition.test === "hit_down")) {
    return `locked. i'll call it on ${mark}, sooner if it gets there.`;
  }
  return `locked. i'll call it on ${mark}.`;
}

function observedText(settlement: WagerSettlement): string {
  const { wager, observed, conditionTrue } = settlement;
  if (observed.kind === "event") return `it resolved ${observed.result}.`;
  const asset = observed.symbol.toLowerCase();
  const { condition } = wager;
  if (condition.kind === "price_target" && (condition.test === "hit_up" || condition.test === "hit_down")) {
    return conditionTrue ? `${asset} hit ${formatPrice(observed.mark)}.` : `${asset} didn't get to ${formatPrice(condition.target)}.`;
  }
  return `${asset}'s at ${formatPrice(observed.mark)}.`;
}

// The market decided it: "btc's at $101,250.40. maya, you're buying dinner. $120 to sam." The bill's own line, which
// the loser confirms before anything moves, follows once the winner sends the bill.
export function wagerSettledLine(settlement: WagerSettlement, members: Members): string {
  const nameOf = namer(members);
  const what = settlement.description ? clean(settlement.description) : "";
  const lost = what ? `you're buying ${what}` : "you lost";
  return `${observedText(settlement)} ${nameOf(settlement.loserHandle)}, ${lost}. `
    + `${formatMoney(settlement.amount)} to ${nameOf(settlement.winnerHandle)}.`;
}

// Bluff couldn't read the market when it mattered, so nobody owes anything.
export function wagerVoidLine(wager: LoserPaysWager): string {
  const { condition } = wager;
  const asset = condition.kind === "event_market" ? "the market" : condition.symbol.toLowerCase();
  return `couldn't read ${asset} at the deadline. bet's off. nobody owes anything.`;
}

// A party withdrew it before it locked.
export function wagerCancelledLine(): string {
  return "bet's off.";
}

// A reply to an offer card with no day and no event market to decide it.
export function wagerAskDateLine(): string {
  return "say when it gets decided. like “loser pays dinner $80 friday”.";
}

// The group's open wagers, one a line: "dinner, $120. btc above $100,000 on the first live mark after fri dec 4. maya
// if it is, sam if not." A proposed one adds "not locked yet."
export function wagerListLine(wagers: readonly LoserPaysWager[], members: Members): string {
  if (wagers.length === 0) return "no active bets.";
  const nameOf = namer(members);
  return wagers.map((wager) => {
    const { claim, ifSo } = conditionText(wager);
    const pending = wager.status === "proposed" ? " not locked yet." : "";
    return `${bill(wager)}. ${claim}. ${nameOf(wager.ifTrueLoserHandle)} ${ifSo}, ${nameOf(wager.ifFalseLoserHandle)} if not.${pending}`;
  }).join("\n");
}
