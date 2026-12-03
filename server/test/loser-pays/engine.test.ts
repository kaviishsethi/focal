import { describe, expect, it } from "vitest";
import { evaluateWager } from "../../src/loser-pays/index.ts";
import type { LoserPaysWager } from "../../src/loser-pays/index.ts";

const deadline = Date.parse("2026-12-03T00:00:00Z");
const usd = (dollars: number) => BigInt(dollars * 1_000_000);

function wager(condition: LoserPaysWager["condition"]): LoserPaysWager {
  return {
    condition, deadline, amount: usd(40), description: "dinner", opponentHandle: "maya", ifTrueLoserHandle: "maya",
    ifFalseLoserHandle: "sam", id: "w-1", app: "imessage", groupId: "group-1", status: "active", proposerHandle: "sam",
    sourceMessageId: "m-1", readbackMessageId: "r-1", proposerConfirmedAt: 0, opponentConfirmedAt: 0, lockedAt: 0,
    winnerHandle: null, loserHandle: null, settledSplitId: null, settledAt: null, cancelledAt: null, cancelReason: null, createdAt: 0,
  };
}

describe("evaluateWager at the deadline", () => {
  const above = wager({ kind: "price_target", symbol: "NVDA", test: "above", target: usd(105) });
  const marks = new Map([["NVDA", usd(110)]]);
  const reads = (marksAsOf: number | undefined) => ({ marks, resolvedMarkets: new Map(), now: deadline + 10_000, marksAsOf });

  it("stays pending on a mark observed before the deadline, even read after it", () => {
    expect(evaluateWager(above, reads(deadline - 30_000))).toEqual({ kind: "pending" });
  });

  it("settles on a mark observed at or after the deadline", () => {
    for (const asOf of [deadline, deadline + 5_000]) {
      expect(evaluateWager(above, reads(asOf))).toMatchObject({ kind: "decided", conditionTrue: true, loserHandle: "maya" });
    }
  });

  it("counts marks without an observation time as read now", () => {
    expect(evaluateWager(above, reads(undefined))).toMatchObject({ kind: "decided", conditionTrue: true });
  });

  it("judges a symbol by its own mark time, not an older unrelated one", () => {
    const btc = wager({ kind: "price_target", symbol: "BTC", test: "above", target: usd(60_000) });
    const fresh = {
      marks: new Map([["BTC", usd(61_000)], ["NVDA", usd(110)]]), resolvedMarkets: new Map(), now: deadline + 10_000,
      marksAsOf: deadline - 30_000, markTimes: new Map([["BTC", deadline + 2_000], ["NVDA", deadline - 30_000]]),
    };
    expect(evaluateWager(btc, fresh)).toMatchObject({ kind: "decided", conditionTrue: true, loserHandle: "maya" });
    expect(evaluateWager(above, fresh)).toEqual({ kind: "pending" });
  });

  it("holds an offer card's direction to the same rule", () => {
    const up = wager({ kind: "offer_card", cardMessageId: "card-1", believerHandle: "maya", symbol: "NVDA", direction: "up", startMark: usd(100) });
    expect(evaluateWager(up, reads(deadline - 30_000))).toEqual({ kind: "pending" });
    expect(evaluateWager(up, reads(deadline))).toMatchObject({ kind: "decided", conditionTrue: true });
  });
});
