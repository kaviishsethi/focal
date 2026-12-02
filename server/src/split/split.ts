import { BPS, MICRO_PER_CENT } from "../basket/config.ts";
import type { Allocation, Item, Receipt, Split, SplitIntent, Tip } from "./types.ts";

type Start = Extract<SplitIntent, { kind: "start" }>;

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function byId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertCents(amount: bigint, what: string): void {
  if (amount < 0n || amount % MICRO_PER_CENT !== 0n) throw new RangeError(`${what} must be whole, nonnegative cents`);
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

// A receipt line of quantity 2 becomes two items, so "who had the second beer" can be asked and answered.
function receiptItems(receipt: Receipt): Item[] {
  const items: Item[] = [];
  for (const line of receipt.items) {
    const units = largestRemainder(cents(line.amount), Array<bigint>(line.quantity).fill(1n));
    for (const unit of units) items.push({ id: String(items.length + 1), label: line.label, amount: unit * MICRO_PER_CENT });
  }
  return items;
}

// Starts an even split: the payer plus whoever was named. The rest of the count, or anyone named who has no member
// id yet, holds an open seat. The bill is the receipt when there is one, else the amount said in the chat.
export function startSplit(intent: Start, at: { id: string; groupId: string; receipt?: Receipt }): Split | undefined {
  const memberIds = unique([intent.payerId, ...intent.memberIds]);
  const openSeats = intent.count === null ? intent.names.length : intent.count - memberIds.length;
  if (openSeats < intent.names.length) throw new RangeError("The count is smaller than the people named");
  const base = { id: at.id, groupId: at.groupId, payerId: intent.payerId, memberIds, mode: "even" as const, openSeats, claims: {} };
  let split: Split;
  if (at.receipt) {
    const { merchant, tax, tip, fees, total } = at.receipt;
    split = { ...base, items: receiptItems(at.receipt), tax, tip, fees, total, merchant };
  } else if (intent.total !== null) {
    assertCents(intent.total, "The total");
    split = { ...base, items: [{ id: "1", label: "bill", amount: intent.total }], tax: 0n, tip: 0n, fees: 0n, total: intent.total, merchant: null };
  } else {
    return undefined;
  }
  return intent.tip === null ? split : setTip(split, intent.tip);
}

// Claimants join the split; the split becomes itemised once anyone claims anything.
export function claim(split: Split, itemId: string, memberIds: readonly string[]): Split {
  if (!split.items.some((item) => item.id === itemId)) throw new RangeError("No such item");
  if (memberIds.length === 0) throw new RangeError("A claim needs a member");
  return {
    ...split,
    mode: "itemised",
    openSeats: 0,
    memberIds: unique([...split.memberIds, ...memberIds]),
    claims: { ...split.claims, [itemId]: unique([...(split.claims[itemId] ?? []), ...memberIds]) },
  };
}

// Sets the tip, replacing any earlier one. A percent is of the subtotal before tax, rounded half up to the cent.
export function setTip(split: Split, tip: Tip): Split {
  const subtotal = split.total - split.tax - split.tip - split.fees;
  const amount = "amount" in tip ? tip.amount : ((cents(subtotal) * tip.bps * 2n + BPS) / (2n * BPS)) * MICRO_PER_CENT;
  assertCents(amount, "The tip");
  return { ...split, tip: amount, total: subtotal + split.tax + amount + split.fees };
}

// Changes who's in. Removed members lose their claims, so their items go back to unassigned, never spread.
// In an even split, someone added fills an open seat before the split grows.
export function changeMembers(split: Split, change: { add?: readonly string[]; remove?: readonly string[] }): Split {
  const removed = new Set(change.remove ?? []);
  const kept = split.memberIds.filter((id) => !removed.has(id));
  const added = unique(change.add ?? []).filter((id) => !kept.includes(id));
  const claims: Record<string, string[]> = {};
  for (const [itemId, ids] of Object.entries(split.claims)) {
    const left = ids.filter((id) => !removed.has(id));
    if (left.length) claims[itemId] = left;
  }
  const openSeats = split.mode === "even" ? Math.max(0, split.openSeats - added.length) : 0;
  return { ...split, memberIds: [...kept, ...added], openSeats, claims };
}

// Re-bases a split said in the chat ("it was $194") on a new amount, keeping any tip already added.
export function setBill(split: Split, amount: bigint): Split {
  const [bill, ...rest] = split.items;
  if (!bill || rest.length) throw new RangeError("Only a one-item bill can be restated");
  assertCents(amount, "The bill");
  return { ...split, items: [{ ...bill, amount }], tax: 0n, fees: 0n, total: amount + split.tip };
}

export function applyIntent(split: Split, intent: Exclude<SplitIntent, { kind: "none" | "start" }>): Split {
  switch (intent.kind) {
    case "claim":
      return intent.claims.reduce((next, { itemId, memberIds }) => claim(next, itemId, memberIds), split);
    case "tip":
      return setTip(split, intent.tip);
    case "correction": {
      const changed = changeMembers(split, { add: intent.add, remove: intent.remove });
      return intent.total === null ? changed : setBill(changed, intent.total);
    }
  }
}

// Every share is whole cents, and the shares plus what's unassigned add up to the total exactly.
export function allocate(split: Split): Allocation {
  assertCents(split.total, "The total");
  const memberIds = [...split.memberIds].sort(byId);
  let weights: bigint[];
  let unassignedWeight: bigint;
  const unclaimedItemIds: string[] = [];

  if (split.mode === "even") {
    weights = memberIds.map(() => 1n);
    unassignedWeight = BigInt(split.openSeats);
  } else {
    const counts = split.items.map((item) => BigInt(split.claims[item.id]?.length ?? 0));
    const scale = counts.reduce((lcm, count) => (count === 0n ? lcm : (lcm * count) / gcd(lcm, count)), 1n);
    const weightOf = new Map(memberIds.map((id) => [id, 0n]));
    unassignedWeight = 0n;
    split.items.forEach((item, index) => {
      const claimants = split.claims[item.id] ?? [];
      const count = counts[index] ?? 0n;
      if (count === 0n) {
        unclaimedItemIds.push(item.id);
        unassignedWeight += cents(item.amount) * scale;
        return;
      }
      for (const id of claimants) weightOf.set(id, (weightOf.get(id) ?? 0n) + (cents(item.amount) * scale) / count);
    });
    weights = memberIds.map((id) => weightOf.get(id) ?? 0n);
  }

  // With nothing to weigh by (no one in, or only free items), the whole bill stays unassigned.
  if (weights.every((weight) => weight === 0n) && unassignedWeight === 0n) unassignedWeight = 1n;
  const parts = largestRemainder(cents(split.total), [...weights, unassignedWeight]);
  const amountOf = new Map(memberIds.map((id, index) => [id, (parts[index] ?? 0n) * MICRO_PER_CENT]));
  return {
    shares: split.memberIds.map((memberId) => ({ memberId, amount: amountOf.get(memberId) ?? 0n })),
    unassigned: (parts[memberIds.length] ?? 0n) * MICRO_PER_CENT,
    unclaimedItemIds,
  };
}

function gcd(a: bigint, b: bigint): bigint {
  return b === 0n ? a : gcd(b, a % b);
}
