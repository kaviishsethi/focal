import { describe, expect, it } from "vitest";
import { decideOffer, sizeBasket } from "../src/basket/index.ts";
import type { Basket, Leg, PriceBelief } from "../src/basket/index.ts";
import { loadCatalog, now } from "./fixtures/load.ts";

const catalog = loadCatalog("explicit");
const belief: PriceBelief = {
  kind: "price", id: "belief", groupId: "demo", memberId: "sam", messageIds: ["sam-1"],
  quote: "lol jensen's cooking again, i'm not selling", subject: "NVIDIA", ticker: "NVDA", assetClass: "equity",
  direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: now,
};

function card(override: Partial<PriceBelief> = {}): Basket {
  const decision = decideOffer({ ...belief, ...override }, { id: "sam", name: "sam" }, [], catalog, now);
  if (decision.kind !== "offer") throw new Error(`no offer: ${decision.reason}`);
  return decision.basket;
}

const spend = (leg: Leg) => leg.kind === "perp" ? leg.collateral : leg.deposit;
const perpOnly = card();
const paired = card({ confidence: "high" });
const btc = card({ subject: "Bitcoin", ticker: null, assetClass: "crypto", horizon: "week", confidence: "high" });

function sized(basket: Basket, amount: bigint): Basket {
  const result = sizeBasket(basket, amount);
  if (result.kind !== "sized") throw new Error(`below the minimum of ${result.minimumMicros}`);
  return result.basket;
}

describe("sizeBasket", () => {
  it("leaves the card unchanged at the card's own amount", () => {
    expect(paired.legs.map((leg) => leg.kind)).toEqual(["perp", "event"]);
    for (const basket of [perpOnly, paired, btc]) {
      expect(sized(basket, basket.maxLoss).legs).toEqual(basket.legs);
    }
  });

  it("scales every leg in proportion to the card", () => {
    const doubled = sized(paired, paired.maxLoss * 2n);
    const [perp, event] = doubled.legs;
    const [cardPerp, cardEvent] = paired.legs;
    if (perp?.kind !== "perp" || event?.kind !== "event" || cardPerp?.kind !== "perp" || cardEvent?.kind !== "event") {
      throw new Error("expected a perp and an event leg");
    }
    expect(perp.numBaseLots).toBe(cardPerp.numBaseLots * 2n);
    expect(perp.collateral).toBe(cardPerp.collateral * 2n);
    expect(event.deposit).toBe(cardEvent.deposit * 2n);
    expect(event.estimatedContractsMicro).toBe(cardEvent.estimatedContractsMicro * 2n);
    expect(event.reason).toBe("pays about $20.50 if nvda hits $176 by dec 31");
    expect(doubled.maxLoss).toBe(paired.maxLoss * 2n);
    expect(doubled.budget).toBe(paired.maxLoss * 2n);
  });

  it("rounds down to whole lots and never spends past the amount", () => {
    for (const basket of [perpOnly, paired, btc]) {
      const minimum = sizeBasket(basket, 1n);
      if (minimum.kind !== "below_minimum") throw new Error("one micro-dollar is below any minimum");
      for (let amount = minimum.minimumMicros; amount < basket.maxLoss * 3n; amount += 70_000n) {
        const result = sized(basket, amount);
        expect(result.legs).toHaveLength(basket.legs.length);
        expect(result.maxLoss).toBe(result.legs.reduce((total, leg) => total + spend(leg), 0n));
        expect(result.maxLoss).toBeLessThanOrEqual(amount);
        for (const leg of result.legs) {
          expect(spend(leg) % 10_000n).toBe(0n);
          if (leg.kind === "perp") expect(leg.numBaseLots).toBeGreaterThanOrEqual(1n);
          else expect(leg.estimatedContractsMicro % 10_000n).toBe(0n);
        }
      }
    }
    // BTC trades in whole coarse lots: just under two lots' worth buys one.
    const [lot] = btc.legs;
    if (lot?.kind !== "perp") throw new Error("expected a BTC perp");
    expect(sized(btc, lot.collateral * 2n - 10_000n).legs).toMatchObject([{ numBaseLots: 1n, collateral: lot.collateral }]);
  });

  it("returns the minimum instead of dropping a leg", () => {
    const [lot] = btc.legs;
    if (lot?.kind !== "perp") throw new Error("expected a BTC perp");
    expect(sizeBasket(btc, lot.collateral - 10_000n)).toEqual({ kind: "below_minimum", minimumMicros: lot.collateral });

    // The paired card's perp needs one share of NVDA; its event leg needs far less. Both stay or neither does.
    const result = sizeBasket(paired, 100_000n);
    expect(result.kind).toBe("below_minimum");
    if (result.kind !== "below_minimum") return;
    const atMinimum = sized(paired, result.minimumMicros);
    expect(atMinimum.legs.map((leg) => leg.kind)).toEqual(["perp", "event"]);
    expect(sizeBasket(paired, result.minimumMicros - 10_000n).kind).toBe("below_minimum");
  });
});
