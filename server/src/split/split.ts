import { BPS, MICRO_PER_CENT } from "../basket/config.ts";
import { splitConfig } from "./config.ts";
import type { Allocation, Item, PostedReceipt, Receipt, Split, SplitIntent, Tip } from "./types.ts";

type Start = Extract<SplitIntent, { kind: "start" }>;

// A bill over splitConfig.maxTotal. Callers turn it into a rejection; it is never clamped.
export class OverLimit extends RangeError {}

// An intent read against an older revision of the split than the one it would change. It is refused whole.
export class StaleSplit extends Error {}

// A start with a bill amount said in the chat and a receipt too. Which one is the bill isn't known, so nothing starts;
// callers reply with whichAmountText.
export class TwoAmounts extends RangeError {}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function byId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertCents(amount: bigint, what: string): void {
  if (amount < 0n || amount % MICRO_PER_CENT !== 0n) throw new RangeError(`${what} must be whole, nonnegative cents`);
}

function assertTotal(total: bigint): void {
  assertCents(total, "The total");
  if (total > splitConfig.maxTotal) throw new OverLimit("The total is over the limit");
}

function same(a: Split, b: Split): boolean {
  const key = (split: Split) => JSON.stringify({ ...split, revision: 0 }, (_, value) => (typeof value === "bigint" ? `${value}n` : value));
  return key(a) === key(b);
}

// Every change goes through here, so the revision always moves forward, and only when something really changed:
// re-adding a member who is already in, or restating the same bill, leaves the split and its revision as they were.
function revise(split: Split, change: Partial<Split>): Split {
  const next = { ...split, ...change, revision: split.revision + 1 };
  assertTotal(next.total);
  return same(split, next) ? split : next;
}

// Divides `total` in proportion to `weights` so the parts add up to it exactly. Remainders go to the largest
// fractional parts; ties go to the earlier index, so callers order participants by member id.
export function largestRemainder(total: bigint, weights: readonly bigint[]): bigint[] {
  const sum = weights.reduce((a, b) => a + b, 0n);
  if (total < 0n || sum <= 0n || weights.some((weight) => weight < 0n)) throw new RangeError("Nothing to divide by");
  const parts = weights.map((weight) => (total * weight) / sum);
  const remainders = weights.map((weight, index) => ({ index, remainder: (total * weight) % sum }));
  let left = total - parts.reduce((a, b) => a + b, 0n);
  remainders.sort((a, b) => (a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1));
  for (const { index } of remainders) {
    if (left === 0n) break;
    parts[index] = (parts[index] ?? 0n) + 1n;
    left -= 1n;
  }
  return parts;
}

function cents(amount: bigint): bigint {
  return amount / MICRO_PER_CENT;
}

// A receipt line of quantity 2 becomes two units of that line, so "who had the second beer" can be asked and answered.
// A unit's amount is for display; allocate shares the line's total, so which unit someone claims never matters.
function receiptItems(receipt: Receipt): Item[] {
  const items: Item[] = [];
  receipt.items.forEach((line, index) => {
    const units = largestRemainder(cents(line.amount), Array<bigint>(line.quantity).fill(1n));
    for (const unit of units) items.push({ id: String(items.length + 1), line: index, label: line.label, amount: unit * MICRO_PER_CENT });
  });
  return items;
}

// Starts an even split at revision 1. Its bill comes from one source: the amount said in the chat, or a receipt, never
// both (TwoAmounts). Its payer is that source's author: the author of the amount's message, or the member who posted
// the receipt. The payer, whoever asked, and whoever was named are in; the rest of the count, or anyone named who has
// no member id yet, holds an open seat.
// `speakers` are the members who sent their own words in the group lately (splitConfig.recentSpeakersMs), from Bluff's
// stored messages, never Bluff. A bare count ("split 4", nobody named or left out) that they number exactly, with the
// payer and whoever asked among them, seats them all; the readback names every one and the payer's 👍 on it is the
// check. Any other number of them leaves the seats open, to be asked about.
export function startSplit(
  intent: Start, at: { id: string; groupId: string; receipt?: PostedReceipt; speakers?: readonly string[] },
): Split | undefined {
  if ((intent.total === null) !== (intent.sourceMessageId === null)) throw new RangeError("A chat amount needs its message");
  if (at.receipt && intent.total !== null) throw new TwoAmounts("A start takes its amount from the chat or a receipt");
  const payerId = at.receipt ? at.receipt.memberId : intent.payerId;
  let memberIds = unique([payerId, intent.payerId, ...intent.memberIds]);
  const bare = intent.count !== null && intent.memberIds.length === 0 && intent.names.length === 0 && !intent.leftOut;
  const spoken = bare ? unique([...memberIds, ...(at.speakers ?? [])]) : [];
  if (bare && spoken.length === intent.count) memberIds = spoken;
  const openSeats = intent.count === null ? intent.names.length : intent.count - memberIds.length;
  if (openSeats < intent.names.length) throw new RangeError("The count is smaller than the people named");
  const base = { id: at.id, groupId: at.groupId, revision: 1, payerId, memberIds, mode: "even" as const, openSeats, claims: {},
    tipBps: null };
  let split: Split;
  if (at.receipt) {
    const { receipt, messageId } = at.receipt;
    const { merchant, tax, tip, fees, total } = receipt;
    split = { ...base, source: "receipt", items: receiptItems(receipt), tax, tip, fees, total, merchant, sourceMessageId: messageId };
  } else if (intent.total !== null && intent.sourceMessageId !== null) {
    assertCents(intent.total, "The total");
    split = {
      ...base, source: "chat", items: [{ id: "1", line: 0, label: "bill", amount: intent.total }], tax: 0n, tip: 0n, fees: 0n,
      total: intent.total, merchant: null, sourceMessageId: intent.sourceMessageId,
    };
  } else {
    return undefined;
  }
  assertTotal(split.total);
  return intent.tip === null ? split : { ...setTip(split, intent.tip), revision: 1 };
}

// Claimants join the split; the split becomes itemised once anyone claims anything. A claimant who wasn't in yet takes
// an open seat while there is one, so someone counted in "split 4" is counted once.
export function claim(split: Split, itemId: string, memberIds: readonly string[]): Split {
  if (!split.items.some((item) => item.id === itemId)) throw new RangeError("No such item");
  if (memberIds.length === 0) throw new RangeError("A claim needs a member");
  const joining = unique(memberIds).filter((id) => !split.memberIds.includes(id));
  return revise(split, {
    mode: "itemised",
    memberIds: unique([...split.memberIds, ...memberIds]),
    openSeats: Math.max(0, split.openSeats - joining.length),
    claims: { ...split.claims, [itemId]: unique([...(split.claims[itemId] ?? []), ...memberIds]) },
  });
}

function tipOn(subtotal: bigint, bps: bigint): bigint {
  return ((cents(subtotal) * bps * 2n + BPS) / (2n * BPS)) * MICRO_PER_CENT;
}

// Sets the tip, replacing any earlier one. A percent is of the subtotal before tax, rounded half up to the cent, and
// at most splitConfig.maxTipBps.
export function setTip(split: Split, tip: Tip): Split {
  if ("bps" in tip && (tip.bps < 0n || tip.bps > splitConfig.maxTipBps)) throw new RangeError("The tip is over 100%");
  const subtotal = split.total - split.tax - split.tip - split.fees;
  const amount = "amount" in tip ? tip.amount : tipOn(subtotal, tip.bps);
  assertCents(amount, "The tip");
  return revise(split, { tip: amount, tipBps: "bps" in tip ? tip.bps : null, total: subtotal + split.tax + amount + split.fees });
}

// Changes who's in. Removed members lose their claims, so their items go back to unassigned, never spread.
// Someone added fills an open seat before the split grows.
export function changeMembers(split: Split, change: { add?: readonly string[]; remove?: readonly string[] }): Split {
  const removed = new Set(change.remove ?? []);
  const kept = split.memberIds.filter((id) => !removed.has(id));
  const added = unique(change.add ?? []).filter((id) => !kept.includes(id));
  const claims: Record<string, string[]> = {};
  for (const [itemId, ids] of Object.entries(split.claims)) {
    const left = ids.filter((id) => !removed.has(id));
    if (left.length) claims[itemId] = left;
  }
  return revise(split, { memberIds: [...kept, ...added], openSeats: Math.max(0, split.openSeats - added.length), claims });
}

// Re-bases a split said in the chat ("it was $194") on a new amount, said in `messageId`, which becomes the message the
// amount came from. Nothing else changes: not the payer, not who's in. A percent tip is recomputed on the new bill; a
// fixed tip is kept as it was. A receipt's total is what was printed, so it is never restated. The same amount again
// changes nothing, so the split keeps quoting the message it came from.
export function setBill(split: Split, amount: bigint, messageId: string): Split {
  if (split.source !== "chat") throw new RangeError("Only a bill said in the chat can be restated");
  const [bill, ...rest] = split.items;
  if (!bill || rest.length) throw new RangeError("A chat bill has exactly one item");
  assertCents(amount, "The bill");
  if (amount === bill.amount) return split;
  const tip = split.tipBps === null ? split.tip : tipOn(amount, split.tipBps);
  return revise(split, { items: [{ ...bill, amount }], tax: 0n, fees: 0n, tip, total: amount + tip, sourceMessageId: messageId });
}

// "it was just us": nobody else is coming, so the open seats close and the bill is split over the members named.
export function closeSeats(split: Split): Split {
  return revise(split, { openSeats: 0 });
}

// Applies a validated intent to the split it was read against, and only to that revision.
export function applyIntent(split: Split, intent: Exclude<SplitIntent, { kind: "none" | "start" }>): Split {
  if (intent.revision !== split.revision) throw new StaleSplit("The intent was read against another revision");
  switch (intent.kind) {
    case "claim": {
      const next = intent.claims.reduce((next, { itemId, memberIds }) => claim(next, itemId, memberIds), split);
      return same(next, split) ? split : { ...next, revision: split.revision + 1 };
    }
    case "tip":
      return setTip(split, intent.tip);
    case "correction": {
      let changed = intent.add.length || intent.remove.length
        ? changeMembers(split, { add: intent.add, remove: intent.remove }) : split;
      if (intent.total !== null) {
        const [messageId, ...more] = intent.messageIds;
        if (messageId === undefined || more.length) throw new RangeError("A restated amount comes from one message");
        changed = setBill(changed, intent.total, messageId);
      }
      if (intent.close) changed = closeSeats(changed);
      // However many steps it took, one intent is one revision.
      return same(changed, split) ? split : { ...changed, revision: split.revision + 1 };
    }
  }
}

// Every share is whole cents, and the shares, the seats and what's unclaimed add up to the total exactly. Each open
// seat weighs what a member does, so the cents a seat would pay are never pushed onto the members.
export function allocate(split: Split): Allocation {
  assertTotal(split.total);
  const memberIds = [...split.memberIds].sort(byId);
  const seatCount = split.openSeats;
  let weights: bigint[];
  let seatWeight: bigint;
  let unclaimedWeight = 0n;
  const unclaimedItemIds: string[] = [];

  if (split.mode === "even") {
    weights = memberIds.map(() => 1n);
    seatWeight = 1n;
  } else {
    // An open seat has claimed nothing, so in an itemised split it weighs nothing; it still blocks requests.
    seatWeight = 0n;
    // Each unit weighs its line's total over the line's units, exactly, so "2 miso soup" at $10.01 weighs 500.5¢ a
    // unit and the odd cent goes by member id, never by which unit was claimed.
    const lines = new Map<number, { cents: bigint; units: bigint }>();
    for (const item of split.items) {
      const line = lines.get(item.line) ?? { cents: 0n, units: 0n };
      lines.set(item.line, { cents: line.cents + cents(item.amount), units: line.units + 1n });
    }
    const parts = split.items.map((item) => {
      const line = lines.get(item.line) ?? { cents: 0n, units: 1n };
      return { item, cents: line.cents, divisor: line.units * BigInt(Math.max(1, split.claims[item.id]?.length ?? 0)) };
    });
    const scale = parts.reduce((lcm, { divisor }) => (lcm * divisor) / gcd(lcm, divisor), 1n);
    const weightOf = new Map(memberIds.map((id) => [id, 0n]));
    for (const { item, cents: lineCents, divisor } of parts) {
      const claimants = split.claims[item.id] ?? [];
      const weight = (lineCents * scale) / divisor;
      if (claimants.length === 0) {
        unclaimedItemIds.push(item.id);
        unclaimedWeight += weight;
        continue;
      }
      for (const id of claimants) weightOf.set(id, (weightOf.get(id) ?? 0n) + weight);
    }
    weights = memberIds.map((id) => weightOf.get(id) ?? 0n);
  }

  const seatWeights = Array<bigint>(seatCount).fill(seatWeight);
  // With nothing to weigh by (no one in, or only free items), the whole bill stays unclaimed.
  if ([...weights, ...seatWeights].every((weight) => weight === 0n) && unclaimedWeight === 0n) unclaimedWeight = 1n;
  const parts = largestRemainder(cents(split.total), [...weights, ...seatWeights, unclaimedWeight]).map((part) => part * MICRO_PER_CENT);
  const amountOf = new Map(memberIds.map((id, index) => [id, parts[index] ?? 0n]));
  const seats = parts.slice(memberIds.length, memberIds.length + seatCount);
  const unclaimed = parts[memberIds.length + seatCount] ?? 0n;
  return {
    shares: split.memberIds.map((memberId) => ({ memberId, amount: amountOf.get(memberId) ?? 0n })),
    seats,
    unassigned: seats.reduce((a, b) => a + b, 0n) + unclaimed,
    unclaimedItemIds,
  };
}

// True while anyone is still to be named or anything is still to be claimed. Counted, never judged by amounts: a seat
// whose share rounds to nothing, or a free item no one claimed, still holds the split open.
export function unresolved(split: Split, allocation: Allocation): boolean {
  return split.openSeats > 0 || allocation.unclaimedItemIds.length > 0 || allocation.unassigned !== 0n;
}

function gcd(a: bigint, b: bigint): bigint {
  return b === 0n ? a : gcd(b, a % b);
}
