// A roast's money says whether it was paper: only when every basket behind the P&L is.
import { describe, expect, it } from "vitest";
import { findDueRoasts } from "../../src/social/index.ts";
import type { BeliefSnapshot, TradeRecord } from "../../src/social/index.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 1_000_000));
const at = Date.parse("2026-12-02T12:00:00Z");
const snap: BeliefSnapshot = {
  beliefId: "b-1", groupId: "g", memberId: "sam", kind: "price", quote: "nvda rips", symbol: "NVDA", direction: "up",
  claim: null, stance: null, marketId: null, entryMarkMicros: usd(100), horizon: "weeks", at, deadlineAt: at + 86_400_000, called: true,
};
const trade = (paper: boolean): TradeRecord => ({
  groupId: "g", offerId: paper ? "o-paper" : "o-live", handle: "sam", memberName: "Sam", side: "call", spentMicros: usd(10),
  currentOrProceedsMicros: usd(9), closed: false, subject: "NVDA", at, paper,
});
const roast = (trades: TradeRecord[]) => findDueRoasts({
  storage: { unroastedDueSnapshots: () => [snap] }, members: [{ handle: "sam", name: "Sam" }], trades,
  marks: new Map([["NVDA", usd(89)]]), resolvedMarkets: new Map(), now: at,
})[0]!;

describe("roast paper flag", () => {
  it("is paper only when every basket on the take is", () => {
    expect(roast([trade(true)])).toMatchObject({ traded: true, paper: true, pnlMicros: -usd(1) });
    expect(roast([trade(true), trade(false)]).paper).toBe(false);
    expect(roast([trade(false)]).paper).toBe(false);
    expect(roast([]).paper).toBe(false);
  });
});
