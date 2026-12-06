import type { PairBalance, SplitSpec, TabExpense, TabSettlement } from "./types.ts";

export function formatCentsDecimal(cents: bigint): string {
  const absolute = cents < 0n ? -cents : cents;
  return `${cents < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

export function formatCents(cents: bigint): string {
  const decimal = formatCentsDecimal(cents < 0n ? -cents : cents);
  return `${cents < 0n ? "-$" : "$"}${decimal.replace(/\.00$/, "")}`;
}

export function parseDollarsToCents(raw: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match?.[1] || match[0] !== raw) return null;
  const cents = BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
  return cents > 0n ? cents : null;
}

type Share = { memberHandle: string; shareCents: bigint };
type SplitFailure =
  | "invalid_total" | "no_others" | "duplicate_member" | "over_total"
  | "under_total" | "invalid_weight" | "self_iou" | "negative_share";
type ShareResult = { ok: true; shares: Share[]; remainderCents: bigint } | { ok: false; reason: SplitFailure };

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const splitFailure = (reason: SplitFailure): ShareResult => ({ ok: false, reason });
const share = (memberHandle: string, shareCents: bigint): Share => ({ memberHandle, shareCents });
const sumShares = (shares: Share[]) => shares.reduce((sum, item) => sum + item.shareCents, 0n);

/** Represent the decimal value of a weight as an integer times a power of ten. */
function decimalWeight(weight: number): { digits: bigint; exponent: number } {
  const [mantissa = "", exponent = "0"] = String(weight).split("e");
  const [whole = "", fraction = ""] = mantissa.split(".");
  return { digits: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
}

export function computeShares(payerHandle: string, spec: SplitSpec): ShareResult {
  const total = spec.totalCents;
  if (total <= 0n) return splitFailure("invalid_total");
  if (spec.kind === "iou") {
    if (spec.debtorHandle === payerHandle) return splitFailure("self_iou");
    return { ok: true, shares: [share(spec.debtorHandle, total)], remainderCents: 0n };
  }

  const handles = spec.kind === "equal" ? spec.participantHandles
    : spec.kind === "custom" ? spec.amounts.map(({ handle }) => handle)
    : spec.weights.map(({ handle }) => handle);
  if (new Set(handles).size !== handles.length) return splitFailure("duplicate_member");
  if (!handles.some((handle) => handle !== payerHandle)) return splitFailure("no_others");

  if (spec.kind === "equal") {
    const count = BigInt(handles.length);
    const floor = total / count;
    const extra = total % count;
    const includesPayer = handles.includes(payerHandle);
    const order = includesPayer ? handles : [...handles].sort(compare);
    const shares = order.map((handle, i) => {
      const extraShare = includesPayer ? (handle === payerHandle ? extra : 0n) : (BigInt(i) < extra ? 1n : 0n);
      return share(handle, floor + extraShare);
    });
    return { ok: true, shares, remainderCents: includesPayer ? extra : 0n };
  }

  if (spec.kind === "custom") {
    if (spec.amounts.some(({ cents }) => cents < 0n)) return splitFailure("negative_share");
    if (!spec.payerIncluded && handles.includes(payerHandle)) return splitFailure("duplicate_member");
    const shares = spec.amounts.map(({ handle, cents }) => share(handle, cents));
    const remaining = total - sumShares(shares);
    if (remaining < 0n) return splitFailure("over_total");
    if (spec.payerIncluded && remaining > 0n) return splitFailure("under_total");
    if (!spec.payerIncluded) shares.push(share(payerHandle, remaining));
    return { ok: true, shares, remainderCents: 0n };
  }

  if (spec.weights.some(({ weight }) => !Number.isFinite(weight) || weight <= 0)) {
    return splitFailure("invalid_weight");
  }
  const weights = spec.weights.map(({ weight }) => decimalWeight(weight));
  const smallestExponent = weights.reduce((smallest, weight) => Math.min(smallest, weight.exponent), Infinity);
  const scaled = weights.map(({ digits, exponent }) => digits * 10n ** BigInt(exponent - smallestExponent));
  const weightSum = scaled.reduce((sum, weight) => sum + weight, 0n);
  const floors = handles.map((handle, i) => share(handle, total * scaled[i]! / weightSum));
  const extra = total - sumShares(floors);
  const payer = floors.find((item) => item.memberHandle === payerHandle);
  if (payer) payer.shareCents += extra;
  else floors.push(share(payerHandle, extra));
  return { ok: true, shares: floors, remainderCents: extra };
}

export function isUsdcHold(settlement: TabSettlement): boolean {
  return settlement.rail === "usdc" && settlement.purpose === "tab"
    && (settlement.status === "prepared" || settlement.status === "submitted");
}

interface Pair {
  low: string;
  high: string;
  changes: Array<{ at: number; cents: bigint }>;
  pending: [bigint, bigint];
}

/** Nets each pair within its chat scope. The caller normally passes one chat's rows. */
export function computePairBalances(expenses: TabExpense[], settlements: TabSettlement[], now = Date.now()): PairBalance[] {
  const pairs = new Map<string, Pair>();
  function pair(app: string, groupId: string, from: string, to: string): [Pair, 0 | 1] {
    const side = from < to ? 0 : 1;
    const [low, high] = side === 0 ? [from, to] : [to, from];
    const key = JSON.stringify([app, groupId, low, high]);
    let entry = pairs.get(key);
    if (!entry) {
      entry = { low, high, changes: [], pending: [0n, 0n] };
      pairs.set(key, entry);
    }
    return [entry, side];
  }

  for (const expense of expenses) {
    if (expense.status !== "open") continue;
    for (const item of expense.shares) {
      if (item.memberHandle === expense.payerHandle || item.shareCents === 0n) continue;
      const [entry, side] = pair(expense.app, expense.groupId, item.memberHandle, expense.payerHandle);
      entry.changes.push({ at: expense.createdAt, cents: side === 0 ? item.shareCents : -item.shareCents });
    }
  }
  for (const settlement of settlements) {
    if (settlement.purpose !== "tab") continue;
    const [entry, side] = pair(settlement.app, settlement.groupId, settlement.payerHandle, settlement.payeeHandle);
    if (settlement.status === "settled") {
      entry.changes.push({
        at: settlement.settledAt ?? settlement.createdAt,
        cents: side === 0 ? -settlement.amountCents : settlement.amountCents,
      });
    } else if (isUsdcHold(settlement)
      || (settlement.rail === "external" && settlement.status === "requested" && now <= settlement.expiresAt)) {
      entry.pending[side] += settlement.amountCents;
    }
  }

  const balances: PairBalance[] = [];
  for (const entry of pairs.values()) {
    let net = 0n;
    let oldestOpenAt = 0;
    for (const { at, cents } of entry.changes.sort((a, b) => a.at - b.at)) {
      const next = net + cents;
      if (net === 0n || (net > 0n) !== (next > 0n)) oldestOpenAt = at;
      net = next;
    }
    if (net === 0n) continue;
    const side = net > 0n ? 0 : 1;
    balances.push({
      fromHandle: side === 0 ? entry.low : entry.high,
      toHandle: side === 0 ? entry.high : entry.low,
      amountCents: side === 0 ? net : -net,
      oldestOpenAt,
      pendingCents: entry.pending[side],
    });
  }
  return balances.sort((a, b) => compare(a.fromHandle, b.fromHandle) || compare(a.toHandle, b.toHandle));
}
