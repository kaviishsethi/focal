import { describe, expect, it } from "vitest";
import { decideOffer, dropLeg, fadeBasket, minimumOf, sizeBasket } from "../src/basket/index.ts";
import type { Basket, Leg, PriceBelief } from "../src/basket/index.ts";
import { config, MICRO_PER_CENT } from "../src/basket/config.ts";
import { loadCatalog, now } from "./fixtures/load.ts";

const catalog = loadCatalog("explicit");
const belief: PriceBelief = {
  kind: "price", id: "belief", groupId: "demo", memberId: "sam", messageIds: ["sam-1"],
  quote: "lol jensen's cooking again, i'm not selling", subject: "NVIDIA", ticker: "NVDA", assetClass: "equity",
  direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: now,
};

function card(override: Partial<PriceBelief> = {}): Basket {
  const decision = decideOffer({ ...belief, ...override }, [], catalog, now);
  if (decision.kind !== "offer") throw new Error(`no offer: ${decision.reason}`);
  return decision.basket;
}

const spend = (leg: Leg) => leg.kind === "perp" ? leg.collateral : leg.deposit;
const cents = (amount: number) => BigInt(Math.round(amount * 100)) * MICRO_PER_CENT;
const ceilCents = (micros: bigint) => (micros + MICRO_PER_CENT - 1n) / MICRO_PER_CENT * MICRO_PER_CENT;
const paired = card();
const perpOnly = card({ direction: "down" });
const btc = card({ subject: "Bitcoin", ticker: null, assetClass: "crypto", horizon: "week" });
const gold = card({ subject: "Gold", ticker: "GOLD", assetClass: "commodity" });

function sized(basket: Basket, amount: bigint) {
  const result = sizeBasket(basket, amount);
  if (result.kind !== "sized") throw new Error(`below the minimum of ${result.minimumMicros}`);
  return result;
}

function perpOf(basket: Basket) {
  const [perp] = basket.legs;
  if (perp?.kind !== "perp") throw new Error("expected a perp leg first");
  return perp;
}

function legsOf(basket: Basket) {
  const [perp, event] = basket.legs;
  if (perp?.kind !== "perp" || event?.kind !== "event") throw new Error("expected a perp and an event leg");
  return { perp, event };
}

describe("sizeBasket", () => {
  it("is handed one perp lot and the event at Jupiter's minimum order", () => {
    const { perp, event } = legsOf(paired);
    expect(perp.numBaseLots).toBe(1n);
    expect(event.deposit).toBe(config.event.minimumDeposit);
    // The lot's cost is exact to the micro-dollar, so cheap lots scale without losing any to cent rounding.
    expect(perp.collateral % MICRO_PER_CENT).not.toBe(0n);
  });

  it("splits a call equally across the legs", () => {
    const lot = legsOf(paired).perp.collateral;
    const { basket, spentMicros } = sized(paired, cents(20));
    const { perp, event } = legsOf(basket);
    expect(event.deposit).toBe(cents(10));
    expect(event.estimatedContractsMicro).toBe(legsOf(paired).event.estimatedContractsMicro * 2n);
    expect(event.reason).toBe("pays about $20.50 if nvda hits $176 by dec 31");
    // As many whole lots as $10 buys, at the lot's exact cost rather than a cent-rounded one.
    expect(perp.numBaseLots).toBe(cents(10) / lot);
    expect(perp.numBaseLots).toBeGreaterThan(cents(10) / ceilCents(lot));
    expect(perp.collateral).toBeLessThanOrEqual(cents(10));
    expect(perp.collateral + lot).toBeGreaterThan(cents(10));
    expect(spentMicros).toBe(perp.collateral + event.deposit);
  });

  it("leaves leftover cents unspent", () => {
    // $20.01 is two $10.00 shares; the odd cent stays in the wallet.
    expect(legsOf(sized(paired, cents(20.01)).basket).event.deposit).toBe(cents(10));
    // BTC's lot costs $6.06, so a $10 share buys one lot and the other $3.94 stays put rather than moving to the event.
    const coarse = sized(btc, cents(20));
    expect(coarse.basket.legs.map(spend)).toEqual([cents(6.06), cents(10)]);
    expect(coarse.spentMicros).toBe(cents(16.06));
  });

  it("puts the whole amount on a basket's one leg", () => {
    const { basket, spentMicros } = sized(gold, cents(20));
    const [perp] = basket.legs;
    if (perp?.kind !== "perp") throw new Error("expected a gold perp");
    expect(perp.numBaseLots).toBe(cents(20) / perpOf(gold).collateral);
    expect(spentMicros).toBe(perp.collateral);
    expect(legsOf(paired).event.deposit).toBe(config.event.minimumDeposit);
    expect(sized(dropLeg(paired, 0), cents(20)).basket.legs).toMatchObject([{ kind: "event", deposit: cents(20) }]);
  });

  it("needs each leg's equal share to fill that leg's own minimum", () => {
    // Two shares of Jupiter's $5 minimum order; one NVDA lot needs far less.
    expect(minimumOf(paired)).toBe(cents(10));
    // Two shares of one BTC lot ($6.06), which is more than the event's $5.
    expect(minimumOf(btc)).toBe(cents(12.12));
    expect(minimumOf(perpOnly)).toBe(ceilCents(perpOf(perpOnly).collateral));
    for (const basket of [paired, btc, perpOnly, gold]) {
      const minimum = minimumOf(basket);
      expect(sizeBasket(basket, minimum).kind).toBe("sized");
      expect(sizeBasket(basket, minimum - 1n)).toEqual({ kind: "below_minimum", minimumMicros: minimum });
    }
    expect(sizeBasket(btc, cents(5))).toEqual({ kind: "below_minimum", minimumMicros: cents(12.12) });
  });

  it("never spends past the amount, across many amounts and baskets", () => {
    const faded = fadeBasket(paired, catalog, now);
    const baskets = [
      paired, perpOnly, btc, gold, dropLeg(paired, 0), dropLeg(paired, 1), dropLeg(btc, 1),
      ...faded.kind === "basket" ? [faded.basket] : [],
    ];
    let seed = 7;
    const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648);
    let sizedCount = 0;
    for (const basket of baskets) {
      const minimum = minimumOf(basket);
      const n = BigInt(basket.legs.length);
      for (let trial = 0; trial < 400; trial++) {
        // Any micro-dollar amount up to $500, with extra weight just around the minimum.
        const amount = trial % 4 === 0 ? minimum + BigInt(random() % 40_000) - 20_000n : BigInt(random() % 500_000_000);
        const result = sizeBasket(basket, amount);
        if (amount < minimum) {
          expect(result).toEqual({ kind: "below_minimum", minimumMicros: minimum });
          continue;
        }
        if (result.kind !== "sized") throw new Error(`refused ${amount} over the minimum ${minimum}`);
        sizedCount++;
        const share = amount / n / MICRO_PER_CENT * MICRO_PER_CENT;
        expect(result.basket.legs).toHaveLength(basket.legs.length);
        expect(result.spentMicros).toBe(result.basket.legs.reduce((total, leg) => total + spend(leg), 0n));
        expect(result.spentMicros).toBeLessThanOrEqual(amount);
        for (const leg of result.basket.legs) {
          expect(spend(leg) % MICRO_PER_CENT).toBe(0n);
          expect(spend(leg)).toBeLessThanOrEqual(share);
          if (leg.kind === "perp") {
            expect(leg.numBaseLots).toBeGreaterThanOrEqual(1n);
          } else {
            expect(leg.deposit).toBe(share);
            expect(leg.deposit).toBeGreaterThanOrEqual(config.event.minimumDeposit);
            expect(leg.estimatedContractsMicro % config.event.contractIncrementMicro).toBe(0n);
            expect(leg.estimatedContractsMicro).toBeGreaterThan(0n);
          }
        }
      }
    }
    expect(sizedCount).toBeGreaterThan(2_000);
  });
});
