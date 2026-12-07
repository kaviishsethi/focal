import { describe, expect, it } from "vitest";
import { combineThesis, decideOffer, fadeBasket, keepOnly, minimumOf, sizeBasket } from "../src/basket/index.ts";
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

const spend = (leg: Leg) => leg.kind === "perp" ? leg.collateral : leg.kind === "spot" ? leg.usdcMicros : leg.deposit;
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

  it("gives a perp-and-event basket's event a quarter of the call, or its $5 minimum when that's more, and the perp the rest", () => {
    const lot = legsOf(paired).perp.collateral;
    // $20: a quarter is $5, the event's minimum, so the perp gets $15.
    const { basket, spentMicros } = sized(paired, cents(20));
    const { perp, event } = legsOf(basket);
    expect(event.deposit).toBe(cents(5));
    expect(event.estimatedContractsMicro).toBe(legsOf(paired).event.estimatedContractsMicro);
    expect(event.reason).toBe("pays about $10.25 if nvda hits $176 by dec 31");
    // As many whole lots as $15 buys, at the lot's exact cost rather than a cent-rounded one.
    expect(perp.numBaseLots).toBe(cents(15) / lot);
    expect(perp.numBaseLots).toBeGreaterThan(cents(15) / ceilCents(lot));
    expect(perp.collateral).toBeLessThanOrEqual(cents(15));
    expect(perp.collateral + lot).toBeGreaterThan(cents(15));
    expect(spentMicros).toBe(perp.collateral + event.deposit);
    // $12: a quarter is $3, under the event's minimum, so the event takes $5 and the perp $7.
    expect(legsOf(sized(paired, cents(12)).basket).event.deposit).toBe(cents(5));
    // $40: a quarter is $10.
    const forty = legsOf(sized(paired, cents(40)).basket);
    expect(forty.event.deposit).toBe(cents(10));
    expect(forty.event.estimatedContractsMicro).toBe(legsOf(paired).event.estimatedContractsMicro * 2n);
    expect(forty.perp.collateral).toBeLessThanOrEqual(cents(30));
  });

  it("leaves leftover cents unspent", () => {
    // $40.03: the quarter rounds down to $10.00; the perp's $30.03 buys whole lots and the rest stays in the wallet.
    expect(legsOf(sized(paired, cents(40.03)).basket).event.deposit).toBe(cents(10));
    // BTC's lot costs $6.06, so the perp's $15 buys two and the other $2.89 stays put rather than moving to the event.
    const coarse = sized(btc, cents(20));
    expect(coarse.basket.legs.map(spend)).toEqual([cents(12.11), cents(5)]);
    expect(coarse.spentMicros).toBe(cents(17.11));
  });

  it("splits a thesis basket equally across its beliefs, each belief's share by its own rule", () => {
    const goldPart = card({ id: "belief-gold", subject: "Gold", ticker: "GOLD", assetClass: "commodity" });
    const thesis = combineThesis([paired, goldPart])!;
    expect(thesis.legs.map((leg) => [leg.kind, leg.beliefId])).toEqual([["perp", undefined], ["event", undefined], ["perp", "belief-gold"]]);
    // $40 is $20 a belief: NVDA's $5 kicker and $15 perp, and gold's $20 perp.
    const { basket, spentMicros } = sized(thesis, cents(40));
    const [nvda, event, gold] = basket.legs;
    expect(event).toMatchObject({ kind: "event", deposit: cents(5) });
    expect(spend(nvda!)).toBeLessThanOrEqual(cents(15));
    expect(gold).toMatchObject({ kind: "perp", symbol: "GOLD" });
    expect(spend(gold!)).toBeLessThanOrEqual(cents(20));
    expect(spentMicros).toBeLessThanOrEqual(cents(40));
    // Each belief needs its own minimum: twice the dearer one.
    expect(minimumOf(thesis)).toBe(2n * (minimumOf(paired) > minimumOf(goldPart) ? minimumOf(paired) : minimumOf(goldPart)));
  });

  it("needs the kicker's minimum and one perp lot, and says the exact minimum below it", () => {
    // Jupiter's $5 minimum order and one $0.16 NVDA lot.
    expect(minimumOf(paired)).toBe(cents(5.16));
    // The $5 kicker and one $6.06 BTC lot; the perp's $6.06 is under three quarters of $11.06, so that bound holds too.
    expect(minimumOf(btc)).toBe(cents(11.06));
    expect(minimumOf(perpOnly)).toBe(ceilCents(perpOf(perpOnly).collateral));
    for (const basket of [paired, btc, perpOnly, gold]) {
      const minimum = minimumOf(basket);
      expect(sizeBasket(basket, minimum).kind).toBe("sized");
      expect(sizeBasket(basket, minimum - 1n)).toEqual({ kind: "below_minimum", minimumMicros: minimum });
    }
    // Under both legs' minimums: nothing is sized, and the result names what it takes.
    expect(sizeBasket(btc, cents(5))).toEqual({ kind: "below_minimum", minimumMicros: cents(11.06) });
    expect(sizeBasket(paired, cents(1))).toEqual({ kind: "below_minimum", minimumMicros: cents(5.16) });
  });

  it("never spends past the amount, across many amounts and baskets", () => {
    const faded = fadeBasket(paired, catalog, now);
    const thesis = combineThesis([paired, card({ id: "belief-gold", subject: "Gold", ticker: "GOLD", assetClass: "commodity" })])!;
    const baskets = [
      paired, perpOnly, btc, gold, thesis, keepOnly(paired, "event")!, keepOnly(paired, "perp")!, keepOnly(btc, "perp")!,
      ...faded.kind === "basket" ? [faded.basket] : [],
    ];
    let seed = 7;
    const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648);
    let sizedCount = 0;
    for (const basket of baskets) {
      const minimum = minimumOf(basket);
      const paired = basket.legs.length === 2 && new Set(basket.legs.map((leg) => leg.kind)).size === 2;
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
        expect(result.basket.legs).toHaveLength(basket.legs.length);
        expect(result.spentMicros).toBe(result.basket.legs.reduce((total, leg) => total + spend(leg), 0n));
        expect(result.spentMicros).toBeLessThanOrEqual(amount);
        for (const leg of result.basket.legs) {
          expect(spend(leg) % MICRO_PER_CENT).toBe(0n);
          if (leg.kind === "perp") {
            expect(leg.numBaseLots).toBeGreaterThanOrEqual(1n);
          } else if (leg.kind === "event") {
            expect(leg.deposit).toBeGreaterThanOrEqual(config.event.minimumDeposit);
            expect(leg.estimatedContractsMicro % config.event.contractIncrementMicro).toBe(0n);
            expect(leg.estimatedContractsMicro).toBeGreaterThan(0n);
          }
        }
        if (paired) {
          // The kicker is a whole-cent quarter, or the event's minimum when that's more.
          const event = result.basket.legs.find((leg) => leg.kind === "event")!;
          const quarter = amount / 4n / MICRO_PER_CENT * MICRO_PER_CENT;
          expect(spend(event)).toBe(quarter > config.event.minimumDeposit ? quarter : config.event.minimumDeposit);
        }
      }
    }
    expect(sizedCount).toBeGreaterThan(2_000);
  });

  it("puts the whole amount on a basket's one leg", () => {
    const { basket, spentMicros } = sized(gold, cents(20));
    const [perp] = basket.legs;
    if (perp?.kind !== "perp") throw new Error("expected a gold perp");
    expect(perp.numBaseLots).toBe(cents(20) / perpOf(gold).collateral);
    expect(spentMicros).toBe(perp.collateral);
    expect(legsOf(paired).event.deposit).toBe(config.event.minimumDeposit);
    expect(sized(keepOnly(paired, "event")!, cents(20)).basket.legs).toMatchObject([{ kind: "event", deposit: cents(20) }]);
  });
});
