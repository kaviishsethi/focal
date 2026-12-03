// A member who folded early stays on their side of the rivalry, after those still holding and tagged.
import { describe, expect, it } from "vitest";
import { computeRivalries, formatRivalries } from "../../src/social/index.ts";
import type { CardParticipant } from "../../src/social/index.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 1_000_000));
const card = { offerId: "offer-1", groupId: "group-1", quote: "btc rips", subject: "btc" };

function participant(handle: string, role: "call" | "fade", pnl: number, closed: boolean): CardParticipant {
  return {
    offerId: "offer-1", groupId: "group-1", handle, memberName: handle, role, amountMicros: usd(5),
    currentOrProceedsMicros: usd(5 + pnl), pnlMicros: usd(pnl), closed,
  };
}

describe("rivalries with a folded caller", () => {
  it("lists holders first and tags the folded caller", () => {
    const rivalries = computeRivalries({
      cards: [card],
      participants: [participant("chloe", "call", -0.32, true), participant("amara", "call", 0.4, false), participant("felix", "fade", -0.1, false)],
    });
    expect(rivalries[0]!.callers.map(({ handle }) => handle)).toEqual(["amara", "chloe"]);
    expect(rivalries[0]!.settled).toBe(false);
    expect(formatRivalries(rivalries)).toBe("rivalries\nbtc: amara, chloe (folded) vs felix. callers +$0.08, faders -$0.10. callers lead.");
  });

  it("does not tag a member who still holds another trade on the card, and names them once", () => {
    const rivalries = computeRivalries({
      cards: [card],
      participants: [participant("chloe", "call", 0, true), participant("chloe", "call", 0, false), participant("felix", "fade", 0, false)],
    });
    expect(formatRivalries(rivalries)).toBe("rivalries\nbtc: chloe vs felix. callers $0, faders $0. tied.");
  });

  it("tags nobody once the card is settled", () => {
    const rivalries = computeRivalries({
      cards: [card], participants: [participant("chloe", "call", 1, true), participant("felix", "fade", -1, true)],
    });
    expect(formatRivalries(rivalries)).toBe("rivalries\nbtc: chloe vs felix. callers +$1, faders -$1. callers lead. settled.");
  });
});
