// The payoff a card previews: cost, max loss, the three-scenario strip and the curve, all from the legs.
import { describe, expect, it } from "vitest";
import { decideOffer, fadeBasket, marksOf, payoff, previewAmount, sizeBasket } from "../src/basket/index.ts";
import type { Basket, EventBelief, EventLeg, Leg, Payoff, PerpLeg, PriceBelief } from "../src/basket/index.ts";
import { MICRO_PER_USD } from "../src/basket/config.ts";
import { isOpenEvent, quoteClaim } from "../src/basket/event.ts";
import { loadCatalog, now } from "./fixtures/load.ts";

// The books the chat demo prices from: every market at its quoted prices, both sides.
const catalog = loadCatalog("quoted");
const marks = marksOf(catalog);
const nvda: PriceBelief = {
  kind: "price", id: "belief", groupId: "demo", memberId: "sam", messageIds: ["sam-1"],
  quote: "lol jensen's cooking again, i'm not selling", subject: "NVIDIA", ticker: "NVDA", assetClass: "equity",
  direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: now,
};
const usd = (dollars: number) => BigInt(dollars) * MICRO_PER_USD;

function card(override: Partial<PriceBelief> = {}, prices = catalog): Basket {
  const decision = decideOffer({ ...nvda, ...override }, [], prices, now);
  if (decision.kind !== "offer") throw new Error(`no offer: ${decision.reason}`);
  return decision.basket;
}

function sized(basket: Basket, amount = usd(20)) {
  const result = sizeBasket(basket, amount);
  if (result.kind !== "sized") throw new Error(`below the minimum of ${result.minimumMicros}`);
  return result;
}

const spendOf = (leg: Leg) => (leg.kind === "perp" ? leg.collateral : leg.kind === "spot" ? leg.usdcMicros : leg.deposit);
const byKind = (result: Payoff) => Object.fromEntries(result.scenarios.map((scenario) => [scenario.kind, scenario]));
const point = (result: Payoff, movePct: number) => {
  if (result.curve.kind !== "moves") throw new Error("expected a moves curve");
  return result.curve.points.find((p) => p.movePct === movePct)!.pnlMicros;
};

/** Every figure a payoff gives is within what went in: nothing loses more than its cost. */
function expectBounded(result: Payoff, basket: Basket) {
  expect(result.totalCostMicros).toBe(basket.legs.reduce((sum, leg) => sum + spendOf(leg), 0n));
  expect(result.maxLossMicros).toBe(result.totalCostMicros);
  const pnls = [
    ...result.scenarios.map(({ pnlMicros }) => pnlMicros),
    ...result.curve.kind === "moves" ? result.curve.points.map(({ pnlMicros }) => pnlMicros) : [result.curve.right, result.curve.wrong],
  ];
  for (const pnl of pnls) expect(pnl >= -result.maxLossMicros).toBe(true);
}

describe("a perp-only basket", () => {
  const noEvents = { ...catalog, events: [] };
  const bull = sized(card({}, noEvents)).basket;
  const bear = sized(card({ direction: "down" }, noEvents)).basket;

  it("gains and loses its exposure times the move, the same either way, and nothing when flat", () => {
    const result = payoff(bull, marks);
    expectBounded(result, bull);
    const { against, flat, thesis_hits: right } = byKind(result);
    expect(right).toMatchObject({ label: "right", summary: "nvda up 10%" });
    expect(against).toMatchObject({ label: "wrong", summary: "nvda down 10%", pnlMicros: -right!.pnlMicros });
    expect(flat).toMatchObject({ label: "flat", summary: "nvda flat", pnlMicros: 0n, returnPct: 0 });
    // 1x: a 10% move is about a tenth of what went in (the fee reserve and the limit buffer take a little off).
    expect(right!.returnPct).toBe(9);
    expect(result.curve.kind).toBe("moves");
    expect(point(result, 10)).toBe(right!.pnlMicros);
    // Linear: 40% is four times 10%, to the micro-dollar's rounding.
    expect(point(result, 40) - 4n * point(result, 10)).toBeLessThanOrEqual(3n);
  });

  it("reads a bear's curve on the take's own axis: right is the price going down", () => {
    const bullish = payoff(bull, marks);
    const bearish = payoff(bear, marks);
    expect(bear.legs).toMatchObject([{ kind: "perp", side: "short" }]);
    expect(byKind(bearish).thesis_hits).toMatchObject({ summary: "nvda down 10%", pnlMicros: byKind(bullish).thesis_hits!.pnlMicros });
    expect(byKind(bearish).against!.summary).toBe("nvda up 10%");
  });
});

describe("a paired kicker basket", () => {
  const offered = card();
  const { basket, spentMicros } = sized(offered);
  const [perp, event] = basket.legs as [PerpLeg, EventLeg];
  const result = payoff(basket, marks);

  it("is the perp and the event the split sized, and loses no more than it spent", () => {
    expect(basket.legs).toMatchObject([{ kind: "perp", side: "long" }, { kind: "event", outcome: "yes", condition: "hit_up" }]);
    expect(event.deposit).toBe(usd(5));
    expect(result.totalCostMicros).toBe(spentMicros);
    expectBounded(result, basket);
  });

  it("strips three scenarios: wrong, flat (the kicker lost), and right far enough to hit the strike", () => {
    const { against, flat, thesis_hits: right } = byKind(result);
    expect(flat).toMatchObject({ pnlMicros: -event.deposit, summary: "nvda flat, the bet loses" });
    expect(against).toMatchObject({ pnlMicros: -6_473_194n, summary: "nvda down 10%, the bet loses" });
    // The $176 strike is 12.3% over the mark, so the right case moves that far, not just 10%, and the bet pays.
    expect(right).toMatchObject({ pnlMicros: 7_064_975n, summary: "nvda up 12%, the bet pays", returnPct: 35 });
    expect(right!.pnlMicros - (event.estimatedPayout - event.deposit)).toBeGreaterThan(0n);
    expect(perp.collateral + event.deposit).toBe(result.totalCostMicros);
  });

  it("agrees with its curve where the moves are the same, and jumps where the bet starts paying", () => {
    const { against, flat } = byKind(result);
    expect(point(result, -10)).toBe(against!.pnlMicros);
    expect(point(result, 0)).toBe(flat!.pnlMicros);
    // +10% is short of $176: the perp's gain, the kicker lost. +20% is past it: the payout lands.
    expect(point(result, 10)).toBe(point(result, 0) + (point(result, 0) - point(result, -10)));
    expect(point(result, 20) - point(result, 10)).toBeGreaterThan(event.estimatedPayout - perp.collateral / 10n);
  });

  it("is deterministic: the same basket and marks give the same payoff", () => {
    expect(payoff(basket, marks)).toEqual(result);
  });

  it("flips for a fade: the fade is right when the price goes the other way", () => {
    const faded = fadeBasket(offered, catalog, now);
    if (faded.kind !== "basket") throw new Error(faded.reason);
    const fade = sized(faded.basket).basket;
    const flipped = payoff(fade, marks);
    expectBounded(flipped, fade);
    expect(fade.legs[0]).toMatchObject({ kind: "perp", side: "short" });
    expect(byKind(flipped).thesis_hits!.summary).toMatch(/^nvda down \d+%/);
    expect(byKind(flipped).thesis_hits!.pnlMicros).toBeGreaterThan(0n);
    // Its NO on "hits $176" still pays on a 10% rally, so wrong moves up far enough to reach $176, and loses.
    expect(byKind(flipped).against!.summary).toBe("nvda up 12%, the bet loses");
    expect(byKind(flipped).against!.pnlMicros).toBeLessThan(0n);
  });
});

describe("an event-only basket", () => {
  const market = catalog.events.find((m) => isOpenEvent(m, now) && quoteClaim(m, "yes") && quoteClaim(m, "no"))!;
  const claim: EventBelief = {
    kind: "event", id: "claim", groupId: "demo", memberId: "sam", messageIds: ["sam-2"], quote: "it happens", claim: "it happens",
    stance: "yes", topics: ["it"], horizon: "weeks", confidence: "medium", tell: null, at: now,
  };
  const basketOf = (outcome: "yes" | "no"): Basket =>
    sized({ belief: { ...claim, stance: outcome }, instrument: null, offeredAt: now, legs: [quoteClaim(market, outcome)!] }).basket;

  it("pays its payout when right and loses its deposit when wrong, as a two-point curve", () => {
    const basket = basketOf("yes");
    const [leg] = basket.legs as [EventLeg];
    const result = payoff(basket, marks);
    expectBounded(result, basket);
    expect(result.curve).toEqual({ kind: "binary", right: leg.estimatedPayout - leg.deposit, wrong: -leg.deposit });
    expect(byKind(result).flat).toMatchObject({ pnlMicros: -leg.deposit, summary: "the bet loses" });
    expect(byKind(result).thesis_hits!.summary).toBe("the bet pays");
  });

  it("pays a NO when nothing happens too", () => {
    const basket = basketOf("no");
    const [leg] = basket.legs as [EventLeg];
    const { flat, thesis_hits: right, against } = byKind(payoff(basket, marks));
    expect(flat!.pnlMicros).toBe(leg.estimatedPayout - leg.deposit);
    expect(right!.pnlMicros).toBe(flat!.pnlMicros);
    expect(against!.pnlMicros).toBe(-leg.deposit);
  });
});

describe("previewAmount", () => {
  it("previews at $20, or the least call rounded up to whole dollars when that's more", () => {
    expect(previewAmount(usd(5) + 160_000n)).toBe(usd(20));
    expect(previewAmount(usd(20))).toBe(usd(20));
    expect(previewAmount(usd(20) + 1n)).toBe(usd(21));
  });

  it("refuses a basket with no legs", () => {
    expect(() => payoff({ ...card(), legs: [] })).toThrow(RangeError);
  });
});
