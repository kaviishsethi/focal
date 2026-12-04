import { describe, expect, it } from "vitest";
import { combineThesis, keepOnly, sizeBasket } from "../../src/basket/index.ts";
import type { Basket, EventLeg, Leg, PerpLeg } from "../../src/basket/index.ts";
import { executionConfig } from "../../src/execution/config.ts";
import { chooseChild, lamportsNeeded, plan } from "../../src/execution/plan.ts";
import type { ChainFacts, ChildFact } from "../../src/execution/plan.ts";
import { ASSET_IDS, card, eventOnly, paired, perpOnly } from "./fakes.ts";

const L = executionConfig.lamports;
const spend = (leg: Leg) => (leg.kind === "perp" ? leg.collateral : leg.deposit);
const perpOf = (legs: readonly Leg[]) => legs.find((leg): leg is PerpLeg => leg.kind === "perp")!;
const eventOf = (legs: readonly Leg[]) => legs.find((leg): leg is EventLeg => leg.kind === "event")!;
const slots = (filled: ChildFact[] = []): ChildFact[] =>
  Array.from({ length: 100 }, (_, i) => filled.find((c) => c.index === i + 1) ?? { index: i + 1, exists: false, isolated: false, positions: [] });

/** A member with plenty of SOL and USDC, already onboarded to Phoenix. */
function facts(override: Partial<ChainFacts> = {}): ChainFacts {
  return {
    lamports: 50_000_000n,
    usdcMicros: 100_000_000n,
    phoenixCross: true,
    phusdAccount: true,
    children: slots(),
    eventPositions: new Set(),
    // About $72.71 a SOL: 13,757,844 lamports for $1, as in the recorded swap build.
    solQuote: { usdcMicros: 1_000_000n, lamports: 13_757_844n },
    assetIds: ASSET_IDS,
    ...override,
  };
}
/** What these tests call each card for: $20. */
const AMOUNT = 20_000_000n;
const fresh = (override: Partial<ChainFacts> = {}) => facts({ lamports: 0n, phoenixCross: false, phusdAccount: false, ...override });

function planned(basket: Basket, amount: bigint, chain: ChainFacts) {
  const result = plan(basket, amount, chain);
  if (result.kind !== "plan") throw new Error(`no plan: ${result.kind}`);
  return result;
}

describe("plan", () => {
  it("runs the card as sized, with no gas, when the member's SOL already covers it", () => {
    const result = planned(paired, AMOUNT, facts());
    expect(result.gasMicros).toBe(0n);
    expect(result.steps.map((s) => s.kind)).toEqual(["phoenix_open", "jupiter_order"]);
    const sized = sizeBasket(paired, AMOUNT);
    if (sized.kind !== "sized") throw new Error("expected a sized card");
    expect(result.legs.map(spend)).toEqual(sized.basket.legs.map(spend));
  });

  it("puts a first call's gas swap inside the called amount, and splits what's left between the perp and its kicker", () => {
    const amount = AMOUNT;
    const result = planned(paired, amount, fresh());
    expect(result.steps.map((s) => s.kind)).toEqual(["gas", "phoenix_onboard", "phoenix_open", "jupiter_order"]);
    expect(result.gasMicros).toBeGreaterThan(1_000_000n);
    expect(result.gasMicros % 10_000n).toBe(0n);
    // Everything, gas included, stays inside the amount.
    expect(result.gasMicros + result.legs.reduce((sum, leg) => sum + spend(leg), 0n)).toBeLessThanOrEqual(amount);
    expect(result.steps.reduce((sum, step) => sum + step.usdcMicros, 0n)).toBeLessThanOrEqual(amount);
    // The event kicker gets a quarter of what the gas leaves, or its $5 minimum when that's more; the perp spends
    // what whole lots of the rest buy.
    const left = amount - result.gasMicros;
    const quarter = left / 4n / 10_000n * 10_000n;
    const kicker = quarter > 5_000_000n ? quarter : 5_000_000n;
    expect(eventOf(result.legs).deposit).toBe(kicker);
    const perp = perpOf(result.legs);
    expect(perp.collateral).toBeLessThanOrEqual(left - kicker);
    expect(perp.collateral + perpOf(paired.legs).collateral).toBeGreaterThan(left - kicker);
    expect(perp.priceLimit).toBe(perpOf(paired.legs).priceLimit);
    // Onboarding moves no USDC.
    expect(result.steps.find((s) => s.kind === "phoenix_onboard")?.usdcMicros).toBe(0n);
  });

  it("sizes the swap to this call's need plus a tenth for fees, from the quote with a 1% margin, and no spare order", () => {
    const chain = fresh();
    const need = L.floor + L.eventNewPosition + L.phoenixOnboarding + L.phoenixChild + L.tokenAccount;
    expect(lamportsNeeded(paired, chain)).toBe(need);
    const result = planned(paired, AMOUNT, chain);
    expect(result.needLamports).toBe(need);
    expect(executionConfig.feeBufferBps).toBe(1_000n);
    const exact = Number(need) * 1.1 / 13_757_844 * 1.01;
    expect(Number(result.gasMicros) / 1e6).toBeCloseTo(Math.ceil(exact * 100) / 100, 2);
    // A first perp-and-event call when the member pays every rent: $1.50 at this quote (was $1.79 with a spare order).
    expect(result.gasMicros).toBe(1_500_000n);
  });

  it("swaps only the shortfall when the member already holds some SOL", () => {
    const need = lamportsNeeded(paired, fresh());
    const some = planned(paired, AMOUNT, fresh({ lamports: need / 2n }));
    const none = planned(paired, AMOUNT, fresh());
    expect(some.gasMicros).toBeLessThan(none.gasMicros);
    expect(some.gasMicros).toBeGreaterThan(0n);
  });

  it("skips the swap once the member's SOL covers this call, and tops up only when it doesn't", () => {
    const need = lamportsNeeded(paired, facts({ lamports: 0n }));
    expect(planned(paired, AMOUNT, facts({ lamports: need })).gasMicros).toBe(0n);
    expect(planned(paired, AMOUNT, facts({ lamports: need - 1n })).gasMicros).toBeGreaterThan(0n);
  });

  it("counts an event leg on a held position as cheaper", () => {
    const leg = eventOf(paired.legs);
    const held = facts({ lamports: 0n, eventPositions: new Set([`${leg.marketId}:${leg.outcome}`]) });
    expect(lamportsNeeded(paired, facts({ lamports: 0n })) - lamportsNeeded(paired, held)).toBe(L.eventNewPosition - L.eventExistingPosition);
  });

  it("takes an event-only basket's gas from its deposit, and calls it too small under Jupiter's $5", () => {
    const tooSmall = plan(eventOnly, 5_000_000n, fresh());
    expect(tooSmall).toEqual({ kind: "too_small", minimumMicros: 6_000_000n });
    const result = planned(eventOnly, 6_000_000n, fresh());
    expect(result.steps.map((s) => s.kind)).toEqual(["gas", "jupiter_order"]);
    // An event-only member's swap: the floor and one order, plus a tenth, $0.53 (was $0.91 with a spare order).
    expect(result.gasMicros).toBe(530_000n);
    expect(result.gasMicros + eventOf(result.legs).deposit).toBeLessThanOrEqual(6_000_000n);
    expect(eventOf(result.legs).deposit).toBeGreaterThanOrEqual(5_000_000n);
  });

  it("calls a perp leg too small when the gas leaves less than one lot", () => {
    const perp = perpOf(perpOnly.legs);
    const oneLot = perp.collateral / perp.numBaseLots + 10_000n;
    const result = plan(perpOnly, oneLot, fresh());
    expect(result.kind).toBe("too_small");
    if (result.kind !== "too_small") return;
    expect(result.minimumMicros).not.toBeNull();
    expect(planned(perpOnly, result.minimumMicros!, fresh()).legs).toHaveLength(1);
  });

  it("weighs the member's USDC against what the plan will spend after lot rounding, not the called amount", () => {
    const result = planned(paired, 10_000_000n, facts());
    const spent = result.gasMicros + result.legs.reduce((sum, leg) => sum + spend(leg), 0n);
    expect(spent).toBeLessThan(10_000_000n);
    expect(plan(paired, 10_000_000n, facts({ usdcMicros: spent })).kind).toBe("plan");
    expect(plan(paired, 10_000_000n, facts({ usdcMicros: spent - 1n }))).toEqual({ kind: "insufficient_funds" });
  });

  it("refuses a perp market it has no Phoenix asset ID for", () => {
    expect(plan(paired, AMOUNT, facts({ assetIds: new Map() }))).toEqual({ kind: "unknown_market" });
  });
});

describe("chooseChild", () => {
  const nvda = 7;
  const child = (index: number, positions: ChildFact["positions"]): ChildFact => ({ index, exists: true, isolated: true, positions });

  it("adds a same-direction basket to the child already holding that asset", () => {
    const children = slots([child(1, [{ assetId: 3, baseLots: 10n }]), child(2, []), child(3, [{ assetId: nvda, baseLots: 40n }])]);
    expect(chooseChild(children, nvda, "long")).toEqual({ index: 3, register: false, merge: true });
    const result = planned(paired, AMOUNT, facts({ children }));
    expect(result.steps.find((s) => s.kind === "phoenix_open")).toMatchObject({ child: { index: 3, merge: true, register: false } });
  });

  it("never nets: the opposite direction gets a fresh child, never the one holding the asset", () => {
    const children = slots([child(1, [{ assetId: nvda, baseLots: -40n }]), child(2, [{ assetId: 3, baseLots: 1n }])]);
    expect(chooseChild(children, nvda, "long")).toEqual({ index: 3, register: true, merge: false });
    const shortChildren = slots([child(1, [{ assetId: nvda, baseLots: 40n }])]);
    expect(chooseChild(shortChildren, nvda, "short")).toEqual({ index: 2, register: true, merge: false });
    // A fresh child costs rent when the member pays it.
    expect(lamportsNeeded(paired, facts({ lamports: 0n, children })) - lamportsNeeded(paired, facts({ lamports: 0n, children: slots([child(1, [])]) })))
      .toBe(executionConfig.sponsorPaysRent ? 0n : L.phoenixChild);
  });

  it("reuses an empty or flat isolated child before registering a new one, and skips cross or odd accounts", () => {
    expect(chooseChild(slots([child(1, [{ assetId: nvda, baseLots: 0n }])]), nvda, "short")).toEqual({ index: 1, register: false, merge: false });
    expect(chooseChild(slots([child(1, [{ assetId: 4, baseLots: 0n }]), child(2, [])]), nvda, "long")).toEqual({ index: 2, register: false, merge: false });
    const odd = { index: 1, exists: true, isolated: false, positions: [] };
    expect(chooseChild(slots([odd]), nvda, "long")).toEqual({ index: 2, register: true, merge: false });
    expect(chooseChild([{ index: 0, exists: false, isolated: false, positions: [] }], nvda, "long")).toBeNull();
  });

  it("has nowhere to go when every slot holds something else", () => {
    const full = Array.from({ length: 100 }, (_, i) => child(i + 1, [{ assetId: 1, baseLots: 1n }]));
    expect(chooseChild(full, nvda, "long")).toBeNull();
    expect(plan(paired, AMOUNT, facts({ children: full }))).toEqual({ kind: "no_child" });
  });

});

describe("thesis plan", () => {
  it("gives each perp of a thesis basket its own child, and each belief an equal share of the amount", () => {
    const btc = keepOnly(card({ id: "belief-btc", subject: "Bitcoin", ticker: null, assetClass: "crypto", horizon: "week" }), "perp")!;
    const thesis = combineThesis([paired, btc])!;
    expect(thesis.also?.map(({ belief }) => belief.id)).toEqual(["belief-btc"]);
    const assetIds = new Map([...ASSET_IDS, ["BTC", 1]]);
    // The member already holds an NVDA short on child 1: the long never nets against it.
    const held: ChildFact = { index: 1, exists: true, isolated: true, positions: [{ assetId: 7, baseLots: -1_000n }] };
    const result = planned(thesis, 40_000_000n, facts({ assetIds, children: slots([held]) }));
    expect(result.steps.map((s) => s.kind)).toEqual(["phoenix_open", "phoenix_open", "jupiter_order"]);
    const opens = result.steps.flatMap((s) => (s.kind === "phoenix_open" ? [s] : []));
    expect(opens.map((s) => [s.leg.symbol, s.assetId])).toEqual([["NVDA", 7], ["BTC", 1]]);
    expect(new Set(opens.map((s) => s.child.index)).size).toBe(2);
    expect(opens.map((s) => s.child.index)).not.toContain(1);
    // $20 a belief: NVDA's $5 kicker and $15 of perp, BTC's $20 of perp in whole $6.06 lots.
    expect(eventOf(result.legs).deposit).toBe(5_000_000n);
    expect(perpOf(result.legs).collateral).toBeLessThanOrEqual(15_000_000n);
    const btcLeg = result.legs.find((leg): leg is PerpLeg => leg.kind === "perp" && leg.symbol === "BTC")!;
    expect(btcLeg).toMatchObject({ numBaseLots: 3n, beliefId: "belief-btc" });
    expect(result.legs.reduce((sum, leg) => sum + spend(leg), 0n)).toBeLessThanOrEqual(40_000_000n);
    // A thesis perp Phoenix doesn't list fails the whole plan before anything is built.
    expect(plan(thesis, 40_000_000n, facts()).kind).toBe("unknown_market");
  });
});
