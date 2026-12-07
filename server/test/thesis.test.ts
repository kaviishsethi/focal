// A thesis: up to three beliefs from one message on one card, each backed by its own legs.
import { describe, expect, it } from "vitest";
import {
  combineThesis, decideOffer, keepOnly, legsByPart, marksOf, maxThesisParts, minimumOf, partOf, partsOf, payoff,
  renderOffer, sizeBasket,
} from "../src/basket/index.ts";
import type { Basket, Leg, PriceBelief } from "../src/basket/index.ts";
import { MICRO_PER_USD } from "../src/basket/config.ts";
import { loadCatalog, now } from "./fixtures/load.ts";

const catalog = loadCatalog("quoted");
const base: PriceBelief = {
  kind: "price", id: "nvda", groupId: "demo", memberId: "sam", messageIds: ["sam-1"],
  quote: "nvda rips, btc too, and gold", subject: "NVIDIA", ticker: "NVDA", assetClass: "equity",
  direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: now,
};

function card(id: string, override: Partial<PriceBelief> = {}): Basket {
  const decision = decideOffer({ ...base, id, ...override }, [], catalog, now);
  if (decision.kind !== "offer") throw new Error(`no offer: ${decision.reason}`);
  return decision.basket;
}

const nvda = card("nvda");
const btc = card("btc", { subject: "Bitcoin", ticker: null, assetClass: "crypto", horizon: "week" });
const gold = card("gold", { subject: "Gold", ticker: "GOLD", assetClass: "commodity" });
const tsla = card("tsla", { subject: "Tesla", ticker: "TSLA" });
const nvdaBear = card("nvda-bear", { direction: "down" });
const spendOf = (leg: Leg) => (leg.kind === "perp" ? leg.collateral : leg.kind === "spot" ? leg.usdcMicros : leg.deposit);
const symbolsOf = (basket: Basket) => basket.legs.flatMap((leg) => (leg.kind === "perp" ? [`${leg.symbol} ${leg.side}`] : []));
const thesis = combineThesis([nvda, btc, gold])!;

describe("combineThesis", () => {
  it("puts each belief's legs on one basket, the first the primary and the rest tagged parts", () => {
    expect(thesis.belief.id).toBe("nvda");
    expect(thesis.also?.map(({ belief }) => belief.id)).toEqual(["btc", "gold"]);
    expect(partsOf(thesis).map(({ belief }) => belief.id)).toEqual(["nvda", "btc", "gold"]);
    // The primary's legs carry no beliefId; every later part's do.
    expect(thesis.legs.map((leg) => leg.beliefId)).toEqual([undefined, undefined, "btc", "btc", "gold"]);
    expect(thesis.legs.map((leg) => partOf(thesis, leg).belief.id)).toEqual(["nvda", "nvda", "btc", "btc", "gold"]);
    expect(legsByPart(thesis).map((legs) => legs.length)).toEqual([2, 2, 1]);
  });

  it("holds at most three parts", () => {
    expect(maxThesisParts).toBe(3);
    const four = combineThesis([nvda, btc, gold, tsla])!;
    expect(partsOf(four).map(({ belief }) => belief.id)).toEqual(["nvda", "btc", "gold"]);
  });

  it("leaves out a later belief on an asset or a market an earlier part already backs, so no two legs net", () => {
    const overlapping = combineThesis([nvda, nvdaBear, btc])!;
    expect(partsOf(overlapping).map(({ belief }) => belief.id)).toEqual(["nvda", "btc"]);
    expect(symbolsOf(overlapping)).toEqual(["NVDA long", "BTC long"]);
    // One Phoenix child per perp: every perp symbol on a thesis is distinct.
    const perps = thesis.legs.flatMap((leg) => (leg.kind === "perp" ? [leg.symbol] : []));
    expect(new Set(perps).size).toBe(perps.length);
  });

  it("is the one basket as it was for a single belief, and nothing for none", () => {
    expect(combineThesis([nvda])).toBe(nvda);
    expect(combineThesis([])).toBeUndefined();
    expect(() => partOf(nvda, { ...nvda.legs[0]!, beliefId: "elsewhere" })).toThrow(RangeError);
  });

  it("renders one card naming every part, with one minimum and one preview", () => {
    const { card: rendered, chatLines } = renderOffer(thesis, marksOf(catalog));
    expect(chatLines).toEqual(["long nvda and a yes, long btc and a yes and long gold. card's below. call?"]);
    expect(rendered.lines.filter((line) => /^bullish /.test(line))).toEqual([
      "bullish NVDA · a few weeks · medium", "bullish BTC · this week · medium", "bullish GOLD · a few weeks · medium",
    ]);
    expect(rendered.lines.at(-2)).toBe("min $33.18");
    expect(rendered.amountMicros).toBe(34n * MICRO_PER_USD);
  });
});

describe("sizing a thesis", () => {
  it("gives each part an equal share, each at least its own minimum, and never spends past the amount", () => {
    // BTC's part needs $11.06, so three equal parts need three of that.
    expect(minimumOf(thesis)).toBe(3n * minimumOf(btc));
    expect(sizeBasket(thesis, minimumOf(thesis) - 1n)).toEqual({ kind: "below_minimum", minimumMicros: minimumOf(thesis) });
    for (const dollars of [34n, 60n, 100n, 257n]) {
      const amount = dollars * MICRO_PER_USD;
      const result = sizeBasket(thesis, amount);
      if (result.kind !== "sized") throw new Error("above the minimum");
      expect(result.spentMicros).toBeLessThanOrEqual(amount);
      expect(result.spentMicros).toBe(result.basket.legs.reduce((sum, leg) => sum + spendOf(leg), 0n));
      const share = amount / 3n;
      for (const legs of legsByPart(result.basket)) {
        expect(legs.reduce((sum, leg) => sum + spendOf(leg), 0n)).toBeLessThanOrEqual(share);
      }
    }
  });

  it("previews one payoff across every part, naming each underlying", () => {
    const sized = sizeBasket(thesis, 60n * MICRO_PER_USD);
    if (sized.kind !== "sized") throw new Error("above the minimum");
    const result = payoff(sized.basket, marksOf(catalog));
    expect(result.maxLossMicros).toBe(sized.spentMicros);
    expect(result.scenarios[1]).toMatchObject({ kind: "flat", summary: "nvda flat, btc flat, gold flat, no bet pays" });
    expect(result.scenarios[2]!.summary).toMatch(/^nvda up \d+%, btc up \d+%, gold up 10%, every bet pays$/);
  });
});

describe("keepOnly", () => {
  it("keeps one kind of leg, and promotes the first part still holding legs to primary", () => {
    const perps = keepOnly(thesis, "perp")!;
    expect(perps.legs.every((leg) => leg.kind === "perp")).toBe(true);
    expect(partsOf(perps).map(({ belief }) => belief.id)).toEqual(["nvda", "btc", "gold"]);
    expect(partsOf(keepOnly(thesis, "event")!).map(({ belief }) => belief.id)).toEqual(["nvda", "btc"]);
    expect(keepOnly(gold, "event")).toBeUndefined();
    expect(keepOnly(gold, "perp")).toBe(gold);
    // Gold's part is a perp alone: with it gone, BTC is the primary, and its legs drop their beliefId.
    const promoted = keepOnly(combineThesis([gold, btc])!, "event")!;
    expect(promoted.belief.id).toBe("btc");
    expect(promoted.also).toBeUndefined();
    expect(promoted.legs).toMatchObject([{ kind: "event" }]);
    expect(promoted.legs.every((leg) => leg.beliefId === undefined)).toBe(true);
  });
});
