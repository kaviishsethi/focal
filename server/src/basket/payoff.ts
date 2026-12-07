// What a sized basket pays, by code alone: its cost, its most it can lose, three concrete scenarios and a
// curve. Every figure is integer micro-USD, from the legs' own quotes; nothing here reads a market or a model.
//
// The axis is the take itself: a move of +20% is each underlying moving 20% the way its belief says (up for a
// long, down for a short), so one curve reads the same for a bull, a bear and a thesis of both.
//   - A 1x perp gains or loses its exposure times the move, and is never worth less than nothing: its loss is
//     capped at its collateral (tracking values a held perp the same way, tracking/value.ts). Its exposure is
//     its notional with the 1% limit buffer taken back out, the size at the mark it was quoted at.
//   - A spot buy is exactly linear: the USDC it spent times the token's move, never below losing all of it.
//   - A price template's event leg settles on its condition at the moved price ("above $100,000": strictly
//     above; "hits": at or past), its held side paying $1 a contract.
//   - A claim's event leg (no price behind it) pays when the take is right (a move above zero), loses when it's
//     wrong, and resolves no when nothing happens.
// The scenarios:
//   - against: every underlying moves the wrong way by scenarioMove, or as far as its event leg's strike needs to
//     lose (a NO on a rally level loses only once the rally reaches it), whichever is more, and every claim resolves
//     against the take
//   - flat: nothing moves and nothing happens: templates settle at today's price, a claim resolves no
//   - thesis_hits: every underlying moves the take's way by scenarioMove, or as far as its event leg's strike
//     needs to pay, whichever is more, and every claim pays
// The curve's points use the same rules, so its -10%, 0 and +10% agree with the scenarios wherever the
// thesis move is 10%. A template's underlying with no perp leg to read a mark from takes it from `marks`;
// without one, that leg pays only when the take is right.
import { BPS, config, MICRO_PER_USD } from "./config.ts";
import { abs, decimalToMicro, divideUp } from "./money.ts";
import { partOf } from "./thesis.ts";
import { spendOf } from "./size.ts";
import type { Basket, Direction, EventLeg, PerpLeg, SpotLeg } from "./types.ts";

export const payoffConfig = {
  /** How far a scenario moves an underlying, in basis points: 10%, the same move that makes focal post an update. */
  scenarioMoveBps: 1_000n,
  /** The curve's moves, in percent along the take's axis. */
  curvePct: [-40, -30, -20, -10, 0, 10, 20, 30, 40, 50, 60],
} as const;

export type ScenarioKind = "against" | "flat" | "thesis_hits";

export interface Scenario {
  kind: ScenarioKind;
  label: "wrong" | "flat" | "right";
  pnlMicros: bigint;
  /** P&L over the total cost, in whole percent, rounded toward zero. */
  returnPct: number;
  /** "nvda up 12%, the bet pays" */
  summary: string;
}

export type PayoffCurve =
  /** A basket with a perp or a spot leg: P&L at each move along the take's axis. */
  | { kind: "moves"; points: { movePct: number; pnlMicros: bigint }[] }
  /** Event legs only: P&L when the take is right and when it's wrong. */
  | { kind: "binary"; right: bigint; wrong: bigint };

export interface Payoff {
  totalCostMicros: bigint;
  /** Every leg is a 1x perp, a spot buy or an event deposit, so the most it can lose is what went in. */
  maxLossMicros: bigint;
  scenarios: [Scenario, Scenario, Scenario];
  curve: PayoffCurve;
}

const sideOf = (direction: Direction) => (direction === "up" ? 1n : -1n);

/** Exposure at the quoted mark: the notional was taken at the 1% buffered limit (perp.ts). */
const exposureOf = (leg: PerpLeg) => leg.notional * BPS / (BPS + config.perp.limitBps);

/** A perp's P&L for a move of `bps` the take's way, never below losing its collateral. */
function perpPnl(leg: PerpLeg, bps: bigint): bigint {
  const pnl = exposureOf(leg) * bps / BPS;
  return pnl < -leg.collateral ? -leg.collateral : pnl;
}

/** A spot buy's P&L for a move of `bps` up in its token: linear, never below losing what it spent. */
function spotPnl(leg: SpotLeg, bps: bigint): bigint {
  const pnl = leg.usdcMicros * bps / BPS;
  return pnl < -leg.usdcMicros ? -leg.usdcMicros : pnl;
}

/** How the take did: right, wrong, or nothing happened. */
type Result = "right" | "wrong" | "flat";

/**
 * Whether a held event leg pays: a template on its condition at `price`, a claim by the take's result (when nothing
 * happens, a claim resolves no). A template with no price pays only when the take is right, which is what it backs.
 */
function eventPays(leg: EventLeg, price: bigint | undefined, result: Result): boolean {
  if (leg.condition === null || leg.strike === null) return result === "flat" ? leg.outcome === "no" : result === "right";
  if (price === undefined) return result === "right";
  const strike = strikeOf(leg.strike);
  const happens = {
    above: price > strike, close_above: price > strike, below: price < strike, close_below: price < strike,
    hit_up: price >= strike, hit_down: price <= strike,
  }[leg.condition];
  return happens === (leg.outcome === "yes");
}

const strikeOf = (strike: string) => decimalToMicro(strike.replace(/[$,]/g, ""));
const eventPnl = (leg: EventLeg, pays: boolean) => (pays ? leg.estimatedPayout - leg.deposit : -leg.deposit);

interface Underlying {
  mark: bigint | undefined;
  /** The way the take says it goes. */
  direction: Direction;
}

/** A template leg's symbol: its part's instrument, or the first word of its description on a faded basket. */
function symbolOf(basket: Basket, leg: EventLeg): string | undefined {
  if (leg.condition === null) return undefined;
  return partOf(basket, leg).instrument?.symbol ?? /^(\S+) /.exec(leg.description)?.[1];
}

/** Each underlying in the basket: a perp's own mark and side, a spot leg's entry (bought, so up), else the template's
 * belief and `marks`. */
function underlyings(basket: Basket, marks: ReadonlyMap<string, bigint>): Map<string, Underlying> {
  const found = new Map<string, Underlying>();
  for (const leg of basket.legs) {
    if (leg.kind === "perp") found.set(leg.symbol, { mark: leg.mark, direction: leg.side === "long" ? "up" : "down" });
    if (leg.kind === "spot" && !found.has(leg.symbol)) found.set(leg.symbol, { mark: leg.entryPriceMicros, direction: "up" });
  }
  for (const leg of basket.legs) {
    const { belief } = partOf(basket, leg);
    const symbol = leg.kind === "event" ? symbolOf(basket, leg) : undefined;
    if (symbol === undefined || found.has(symbol) || belief.kind !== "price") continue;
    found.set(symbol, { mark: marks.get(symbol), direction: belief.direction });
  }
  return found;
}

/** The price a move of `bps` the take's way puts an underlying at. */
const movedPrice = ({ mark, direction }: Underlying, bps: bigint) =>
  mark === undefined ? undefined : mark * (BPS + sideOf(direction) * bps) / BPS;

/**
 * The move, in basis points (positive the take's way), at which every template leg on `symbol` settles the way
 * `result` says: each pays when the take is right, each loses when it's wrong. At least scenarioMoveBps either way.
 */
function scenarioMove(basket: Basket, symbol: string, underlying: Underlying, result: "right" | "wrong"): bigint {
  const way = result === "right" ? 1n : -1n;
  let needed: bigint = payoffConfig.scenarioMoveBps;
  const { mark, direction } = underlying;
  if (mark === undefined || mark <= 0n) return way * needed;
  for (const leg of basket.legs) {
    if (leg.kind !== "event" || leg.strike === null || symbolOf(basket, leg) !== symbol) continue;
    const distance = (strikeOf(leg.strike) - mark) * sideOf(direction) * way;
    // One basis point past the strike, so a strict "above" settles too.
    const bps = distance > 0n ? divideUp(distance * BPS, mark) + 1n : 0n;
    // Only a strike this move reaches and that settles the leg that way: a NO on a rally level pays without the
    // rally, and loses only once the price is past it.
    if (bps > needed && eventPays(leg, movedPrice(underlying, way * bps), result) === (result === "right")) needed = bps;
  }
  return way * needed;
}

const percentOf = (pnl: bigint, cost: bigint) => (cost > 0n ? Number(pnl * 100n / cost) : 0);

/** "nvda up 12%": each underlying's move the way its price actually goes. */
function movesSummary(assets: ReadonlyMap<string, Underlying>, bps: (symbol: string) => bigint): string[] {
  return [...assets].map(([symbol, { direction }]) => {
    const move = bps(symbol);
    if (move === 0n) return `${symbol.toLowerCase()} flat`;
    const priceUp = (move > 0n) === (direction === "up");
    return `${symbol.toLowerCase()} ${priceUp ? "up" : "down"} ${(abs(move) + 50n) / 100n}%`;
  });
}

/** "the bet pays", "1 of 2 bets pay", or nothing for a basket with no event leg. */
function betsSummary(total: number, paying: number): string[] {
  if (!total) return [];
  if (total === 1) return [paying ? "the bet pays" : "the bet loses"];
  return [paying === total ? "every bet pays" : paying === 0 ? "no bet pays" : `${paying} of ${total} bets pay`];
}

/** The payoff of a basket sized for a call (sizeBasket), or of a card at its least call. */
export function payoff(basket: Basket, marks: ReadonlyMap<string, bigint> = new Map()): Payoff {
  if (!basket.legs.length) throw new RangeError("A basket needs legs");
  const totalCostMicros = basket.legs.reduce((sum, leg) => sum + spendOf(leg), 0n);
  const assets = underlyings(basket, marks);
  const events = basket.legs.filter((leg): leg is EventLeg => leg.kind === "event");
  const moves = (result: "right" | "wrong") =>
    new Map([...assets].map(([symbol, underlying]) => [symbol, scenarioMove(basket, symbol, underlying, result)]));
  const thesis = moves("right");
  const wrong = moves("wrong");

  /** Which event legs pay, and the basket's P&L, when each underlying moves `bps` the take's way. */
  const outcome = (bps: (symbol: string) => bigint, result: Result) => {
    let pnl = 0n;
    let paying = 0;
    for (const leg of basket.legs) {
      if (leg.kind === "perp") {
        pnl += perpPnl(leg, bps(leg.symbol));
        continue;
      }
      if (leg.kind === "spot") {
        pnl += spotPnl(leg, bps(leg.symbol));
        continue;
      }
      const symbol = symbolOf(basket, leg);
      const asset = symbol === undefined ? undefined : assets.get(symbol);
      const pays = eventPays(leg, asset && movedPrice(asset, bps(symbol!)), result);
      if (pays) paying++;
      pnl += eventPnl(leg, pays);
    }
    return { pnl, paying };
  };
  const scenario = (kind: ScenarioKind, bps: (symbol: string) => bigint, result: Result): Scenario => {
    const { pnl, paying } = outcome(bps, result);
    const summary = [...movesSummary(assets, bps), ...betsSummary(events.length, paying)].join(", ");
    return {
      kind, label: result === "right" ? "right" : result, pnlMicros: pnl, returnPct: percentOf(pnl, totalCostMicros),
      summary: summary || result,
    };
  };
  const move = payoffConfig.scenarioMoveBps;
  const scenarios: Payoff["scenarios"] = [
    scenario("against", (symbol) => wrong.get(symbol) ?? -move, "wrong"),
    scenario("flat", () => 0n, "flat"),
    scenario("thesis_hits", (symbol) => thesis.get(symbol) ?? move, "right"),
  ];
  const curve: PayoffCurve = basket.legs.some((leg) => leg.kind !== "event")
    ? {
      kind: "moves",
      points: payoffConfig.curvePct.map((movePct) => ({
        movePct,
        pnlMicros: outcome(() => BigInt(movePct) * 100n, movePct > 0 ? "right" : movePct < 0 ? "wrong" : "flat").pnl,
      })),
    }
    : { kind: "binary", right: outcome(() => move, "right").pnl, wrong: outcome(() => -move, "wrong").pnl };
  return { totalCostMicros, maxLossMicros: totalCostMicros, scenarios, curve };
}

/** Dollars a whole number of which a preview is shown at: $20, or the least call rounded up when that's more. */
export function previewAmount(minimumMicros: bigint): bigint {
  const dollars = divideUp(minimumMicros, MICRO_PER_USD);
  return (dollars > 20n ? dollars : 20n) * MICRO_PER_USD;
}
