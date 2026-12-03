import type { Outcome } from "../basket/types.ts";
import type { Split } from "../split/types.ts";
import type { LoserPaysStorage } from "./storage.ts";
import type { LoserPaysWager, WagerObservation, WagerSettlement } from "./types.ts";

// Decides locked wagers from the market, by code alone, and hands each decided one back as a bill.
// - above/below and offer_card: the first fresh mark observed at or after the deadline (by the symbol's own time in
//   `markTimes`, else `marksAsOf`; Phoenix's own timestamp, so a cached pre-deadline mark read just after it never
//   decides). None within `lateMs` after it, and the price at the deadline can't be known, so the wager is void and
//   nobody owes anything.
// - hit_up/hit_down: true on the first fresh mark at or past the target before the deadline; false at the deadline if
//   none was. Judged on the marks Bluff reads each tick, so a touch between reads, or while it's down, isn't seen.
// - event_market: the market's resolution, whenever it comes.
// Settling records the outcome (once, compare-and-set on active) before anything is said, so a restart never settles
// twice. No money moves here: the bill is a 1-to-1 split the loser still confirms.

export const loserPaysConfig = {
  lateMs: 15 * 60_000,
} as const;

export interface MarketReads {
  // Fresh Phoenix marks, by symbol, in micro-USD. A symbol whose mark is stale is left out.
  marks: ReadonlyMap<string, bigint>;
  // When the oldest of `marks` was observed. Left out, the marks count as observed at `now`.
  marksAsOf?: number;
  // When each of `marks` was observed, by symbol. A symbol left out falls back to `marksAsOf`.
  markTimes?: ReadonlyMap<string, number>;
  // Jupiter event markets that have resolved, by market id.
  resolvedMarkets: ReadonlyMap<string, Outcome>;
  now: number;
}

export type WagerDecision =
  | { kind: "pending" }
  | { kind: "decided"; conditionTrue: boolean; winnerHandle: string; loserHandle: string; observed: WagerObservation }
  | { kind: "void"; reason: "no_price" };

const pending: WagerDecision = { kind: "pending" };

function decided(wager: LoserPaysWager, conditionTrue: boolean, observed: WagerObservation): WagerDecision {
  const loserHandle = conditionTrue ? wager.ifTrueLoserHandle : wager.ifFalseLoserHandle;
  const winnerHandle = conditionTrue ? wager.ifFalseLoserHandle : wager.ifTrueLoserHandle;
  return { kind: "decided", conditionTrue, winnerHandle, loserHandle, observed };
}

// One wager against the market as read now. Only an active wager is ever decided.
export function evaluateWager(wager: LoserPaysWager, reads: MarketReads): WagerDecision {
  if (wager.status !== "active") return pending;
  const { condition } = wager;
  const { now } = reads;
  if (condition.kind === "event_market") {
    const result = reads.resolvedMarkets.get(condition.marketId);
    return result === undefined ? pending : decided(wager, result === condition.outcome, { kind: "event", result });
  }
  const mark = reads.marks.get(condition.symbol);
  const observed = (at: bigint): WagerObservation => ({ kind: "price", symbol: condition.symbol, mark: at });
  if (condition.kind === "price_target" && (condition.test === "hit_up" || condition.test === "hit_down")) {
    const hit = mark !== undefined
      && (condition.test === "hit_up" ? mark >= condition.target : mark <= condition.target);
    if (now < wager.deadline) return hit && mark !== undefined ? decided(wager, true, observed(mark)) : pending;
    // At or past the deadline only a mark that was read can say it never got there.
    if (mark !== undefined) return decided(wager, false, observed(mark));
    return now > wager.deadline + loserPaysConfig.lateMs ? { kind: "void", reason: "no_price" } : pending;
  }
  if (now < wager.deadline) return pending;
  if (now > wager.deadline + loserPaysConfig.lateMs) return { kind: "void", reason: "no_price" };
  const observedAt = reads.markTimes?.get(condition.symbol) ?? reads.marksAsOf;
  if (mark === undefined || (observedAt !== undefined && observedAt < wager.deadline)) return pending;
  const conditionTrue = condition.kind === "price_target"
    ? (condition.test === "above" ? mark > condition.target : mark < condition.target)
    : (condition.direction === "up" ? mark > condition.startMark : mark < condition.startMark);
  return decided(wager, conditionTrue, observed(mark));
}

// The split id a wager's bill goes out as: one per wager, so opening it twice is refused by the split table's key.
export function settlementSplitId(wagerId: string): string {
  return `wager-${wagerId}`;
}

// Decides every locked wager it can. Each decided one is marked settled and returned as a settlement; each void one is
// cancelled and returned so Bluff can say nobody owes anything.
export function settleWagers(input: MarketReads & { storage: LoserPaysStorage }): {
  settled: WagerSettlement[];
  voided: LoserPaysWager[];
} {
  const settled: WagerSettlement[] = [];
  const voided: LoserPaysWager[] = [];
  for (const wager of input.storage.activeWagers()) {
    const decision = evaluateWager(wager, input);
    if (decision.kind === "void") {
      const cancelled = input.storage.cancel(wager.id, input.now, decision.reason, null);
      if (cancelled) voided.push(cancelled);
      continue;
    }
    if (decision.kind !== "decided") continue;
    const splitId = settlementSplitId(wager.id);
    const marked = input.storage.markSettled(wager.id, decision, splitId, input.now);
    if (!marked) continue;
    settled.push({
      wager: marked, splitId, conditionTrue: decision.conditionTrue, winnerHandle: decision.winnerHandle,
      loserHandle: decision.loserHandle, amount: marked.amount, description: marked.description, observed: decision.observed,
    });
  }
  return { settled, voided };
}

// A settlement as the split it goes out as, at revision 1: the winner is the payer, the loser the only member, so the
// loser's share is the whole amount and the winner is never asked. SplitStorage.create stores it in draft like any
// other split, and nothing moves until the loser confirms their own line.
export function settlementSplit(settlement: WagerSettlement): Split {
  const { wager, amount } = settlement;
  return {
    id: settlement.splitId, groupId: wager.groupId, revision: 1, source: "chat", payerId: settlement.winnerHandle,
    memberIds: [settlement.loserHandle], mode: "even", openSeats: 0,
    items: [{ id: "1", line: 0, label: settlement.description ?? "bet", amount }], claims: {}, tax: 0n, tip: 0n,
    tipBps: null, fees: 0n, total: amount, merchant: null, sourceMessageId: wager.sourceMessageId,
  };
}
