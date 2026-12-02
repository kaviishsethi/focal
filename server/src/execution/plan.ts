// Pure: a requoted basket, the called amount and what the chain says about the member, to the
// ordered steps that carry it out. Nothing here reads the network.
//
// The amount is the limit, gas included. When the member's SOL is short of what this call's legs
// need (plus a fee buffer), a USDC-to-SOL swap comes first and its USDC comes out of the amount: from the perp leg,
// which is resized to what's left after the swap and the event deposits, or from the event legs of
// a basket without one. A Jupiter order under $5 is refused, so an event leg that can't keep $5
// makes the call too small; so does a perp leg that can't keep one lot.
//
// Phoenix holds one position per isolated child. A basket in the same direction as a position the
// member already holds on that asset adds to that child; the opposite direction always gets a fresh
// child, so it never nets against the first.
import { sizeBasket } from "../basket/index.ts";
import type { Basket, EventLeg, Leg, PerpLeg } from "../basket/index.ts";
import { BPS, MICRO_PER_CENT, MICRO_PER_USD } from "../basket/config.ts";
import { divideUp } from "../basket/money.ts";
import { executionConfig } from "./config.ts";

export interface ChildFact {
  /** Subaccount index; 0 is the cross account, so children start at 1. */
  index: number;
  exists: boolean;
  /** An isolated subaccount (one position at most). Anything else is never used. */
  isolated: boolean;
  positions: readonly { assetId: number; baseLots: bigint }[];
}

export interface ChainFacts {
  lamports: bigint;
  usdcMicros: bigint;
  phoenixCross: boolean;
  phusdAccount: boolean;
  /** Every isolated slot, registered or not, in index order. */
  children: readonly ChildFact[];
  /** `${marketId}:${outcome}` for each Jupiter position the member already holds. */
  eventPositions: ReadonlySet<string>;
  /** A fresh USDC-to-SOL quote. */
  solQuote: { usdcMicros: bigint; lamports: bigint };
  /** Phoenix asset IDs by symbol. */
  assetIds: ReadonlyMap<string, number>;
}

export interface ChildChoice {
  index: number;
  /** The slot isn't registered yet, so the open registers it first. */
  register: boolean;
  /** The child already holds this asset in this direction: the basket adds to it. */
  merge: boolean;
}

export type Step =
  | { kind: "gas"; usdcMicros: bigint; needLamports: bigint }
  | { kind: "phoenix_onboard"; usdcMicros: 0n }
  | { kind: "phoenix_open"; usdcMicros: bigint; legIndex: number; leg: PerpLeg; assetId: number; child: ChildChoice }
  | { kind: "jupiter_order"; usdcMicros: bigint; legIndex: number; leg: EventLeg; newPosition: boolean };

export type Plan =
  | { kind: "plan"; steps: Step[]; legs: Leg[]; gasMicros: bigint; needLamports: bigint }
  /** minimumMicros: the least whole-dollar amount that fits, or null when none does within reach. */
  | { kind: "too_small"; minimumMicros: bigint | null }
  | { kind: "insufficient_funds" }
  | { kind: "no_child" }
  | { kind: "unknown_market" };

const floorCents = (micros: bigint) => micros / MICRO_PER_CENT * MICRO_PER_CENT;
const ceilCents = (micros: bigint) => divideUp(micros, MICRO_PER_CENT) * MICRO_PER_CENT;
const spendOf = (leg: Leg) => (leg.kind === "perp" ? leg.collateral : leg.deposit);
export const eventKey = (leg: Pick<EventLeg, "marketId" | "outcome">) => `${leg.marketId}:${leg.outcome}`;
/** How far above the called amount the minimum search looks. */
const minimumSearchUsd = 200n;

/** Where a perp leg goes: the child holding this asset in this direction, else an empty one, else a new one. */
export function chooseChild(children: readonly ChildFact[], assetId: number, side: PerpLeg["side"]): ChildChoice | null {
  const sign = side === "long" ? 1n : -1n;
  let empty: ChildChoice | undefined;
  let fresh: ChildChoice | undefined;
  for (const child of children) {
    if (child.index < 1) continue;
    if (!child.exists) {
      fresh ??= { index: child.index, register: true, merge: false };
      continue;
    }
    if (!child.isolated) continue;
    const open = child.positions.filter((p) => p.baseLots !== 0n);
    const held = open.find((p) => p.assetId === assetId);
    if (held && open.length === 1 && held.baseLots * sign > 0n) return { index: child.index, register: false, merge: true };
    // A flat entry for this asset is as good as empty; any other entry occupies the slot.
    if (open.length === 0 && child.positions.every((p) => p.assetId === assetId)) {
      empty ??= { index: child.index, register: false, merge: false };
    }
  }
  return empty ?? fresh ?? null;
}

/** The SOL this call's legs need in the member's own wallet before they run. */
export function lamportsNeeded(basket: Basket, facts: Omit<ChainFacts, "solQuote">): bigint {
  const perp = basket.legs.find((leg): leg is PerpLeg => leg.kind === "perp");
  const assetId = perp && facts.assetIds.get(perp.symbol);
  return need(basket, facts, perp && assetId !== undefined ? chooseChild(facts.children, assetId, perp.side) : null);
}

function need(basket: Basket, facts: Omit<ChainFacts, "solQuote">, child: ChildChoice | null): bigint {
  const { lamports } = executionConfig;
  let need = lamports.floor;
  for (const leg of basket.legs) {
    if (leg.kind === "event") {
      need += facts.eventPositions.has(eventKey(leg)) ? lamports.eventExistingPosition : lamports.eventNewPosition;
      continue;
    }
    if (!facts.phoenixCross) need += lamports.phoenixOnboarding;
    if (!executionConfig.sponsorPaysRent) {
      if (child?.register) need += lamports.phoenixChild;
      if (!facts.phusdAccount) need += lamports.tokenAccount;
    }
  }
  return need;
}

/** USDC for a swap that brings the balance to `need` plus the fee buffer, sized over the quote. */
function gasFor(need: bigint, facts: ChainFacts): bigint {
  if (facts.lamports >= need) return 0n;
  const short = need + need * executionConfig.feeBufferBps / BPS - facts.lamports;
  const { usdcMicros, lamports } = facts.solQuote;
  if (usdcMicros <= 0n || lamports <= 0n) throw new RangeError("A SOL quote needs positive amounts");
  return ceilCents(divideUp(short * usdcMicros * (BPS + executionConfig.swapMarginBps), lamports * BPS));
}

/** The basket's legs sized to fit `amount` after `gas`, or null when one can't keep its minimum. */
function fit(basket: Basket, amount: bigint, gas: bigint): Leg[] | null {
  const perps = basket.legs.filter((leg): leg is PerpLeg => leg.kind === "perp");
  if (perps.length > 1) throw new RangeError("A basket has one perp leg at most");
  const eventOk = (leg: Leg) => leg.kind !== "event" || leg.deposit >= executionConfig.jupiter.minimumDepositMicros;
  if (amount <= gas) return null;
  const [perp] = perps;
  if (!perp) {
    const sized = sizeBasket(basket, floorCents(amount - gas));
    return sized.kind === "sized" && sized.basket.legs.every(eventOk) ? [...sized.basket.legs] : null;
  }
  const whole = sizeBasket(basket, amount);
  if (whole.kind !== "sized" || !whole.basket.legs.every(eventOk)) return null;
  const deposits = whole.basket.legs.reduce((sum, leg) => sum + (leg.kind === "event" ? leg.deposit : 0n), 0n);
  const share = floorCents(amount - gas - deposits);
  if (share <= 0n) return null;
  const resized = sizeBasket({ ...basket, legs: [perp], maxLoss: perp.collateral }, share);
  if (resized.kind !== "sized") return null;
  return whole.basket.legs.map((leg) => (leg.kind === "perp" ? resized.basket.legs[0]! : leg));
}

export function plan(basket: Basket, amountMicros: bigint, facts: ChainFacts): Plan {
  const perpLeg = basket.legs.find((leg): leg is PerpLeg => leg.kind === "perp");
  let open: { assetId: number; child: ChildChoice } | undefined;
  if (perpLeg) {
    const assetId = facts.assetIds.get(perpLeg.symbol);
    if (assetId === undefined) return { kind: "unknown_market" };
    const child = chooseChild(facts.children, assetId, perpLeg.side);
    if (!child) return { kind: "no_child" };
    open = { assetId, child };
  }
  const needLamports = need(basket, facts, open?.child ?? null);
  const gasMicros = gasFor(needLamports, facts);
  const legs = fit(basket, amountMicros, gasMicros);
  if (!legs) {
    const start = divideUp(amountMicros, MICRO_PER_USD);
    for (let dollars = start; dollars <= start + minimumSearchUsd; dollars++) {
      if (fit(basket, dollars * MICRO_PER_USD, gasMicros)) return { kind: "too_small", minimumMicros: dollars * MICRO_PER_USD };
    }
    return { kind: "too_small", minimumMicros: null };
  }
  const spent = gasMicros + legs.reduce((sum, leg) => sum + spendOf(leg), 0n);
  if (spent > amountMicros) throw new Error("A plan spent past its amount");
  // What the plan will actually spend, after lot rounding, against what the wallet holds.
  if (facts.usdcMicros < spent) return { kind: "insufficient_funds" };

  const steps: Step[] = [];
  if (gasMicros > 0n) steps.push({ kind: "gas", usdcMicros: gasMicros, needLamports });
  if (perpLeg && !facts.phoenixCross) steps.push({ kind: "phoenix_onboard", usdcMicros: 0n });
  legs.forEach((leg, legIndex) => {
    if (leg.kind === "perp") {
      steps.push({ kind: "phoenix_open", usdcMicros: leg.collateral, legIndex, leg, assetId: open!.assetId, child: open!.child });
    }
  });
  legs.forEach((leg, legIndex) => {
    if (leg.kind === "event") {
      steps.push({ kind: "jupiter_order", usdcMicros: leg.deposit, legIndex, leg, newPosition: !facts.eventPositions.has(eventKey(leg)) });
    }
  });
  return { kind: "plan", steps, legs, gasMicros, needLamports };
}
