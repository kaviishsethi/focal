// Pure: a requoted basket, the called amount and what the chain says about the member, to the
// ordered steps that carry it out. Nothing here reads the network.
//
// The amount is the limit, gas included. When the member's SOL is short of what this call's legs
// need (plus a fee buffer), a USDC-to-SOL swap comes first and its USDC comes out of the amount; the
// legs split what's left (sizeBasket: a perp and its event kicker 75/25, anything else evenly). A
// Jupiter order under $5 is refused, so an event leg whose share is under $5 makes the call too
// small; so does a perp leg under one lot.
//
// A spot leg is one Jupiter swap of its USDC into the token, landing in the member's own account for
// it; when that account doesn't exist yet the swap creates it, and the member's SOL pays its rent.
//
// Phoenix holds one position per isolated child, and a thesis basket can hold a perp on each of up
// to three assets, so each perp leg gets its own child. A leg in the same direction as a position the
// member already holds on that asset adds to that child; the opposite direction always gets a fresh
// child, so it never nets against the first.
import { sizeBasket, spendOf } from "../basket/index.ts";
import type { Basket, EventLeg, Leg, PerpLeg, SpotLeg } from "../basket/index.ts";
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
  /** The spot mints the member already has a token account for; absent means none. */
  spotAccounts?: ReadonlySet<string>;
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
  | { kind: "jupiter_order"; usdcMicros: bigint; legIndex: number; leg: EventLeg; newPosition: boolean }
  | { kind: "jupiter_spot_buy"; usdcMicros: bigint; legIndex: number; leg: SpotLeg; newAccount: boolean };

export type Plan =
  | { kind: "plan"; steps: Step[]; legs: Leg[]; gasMicros: bigint; needLamports: bigint }
  /** minimumMicros: the least whole-dollar amount that fits, or null when none does within reach. */
  | { kind: "too_small"; minimumMicros: bigint | null }
  | { kind: "insufficient_funds" }
  | { kind: "no_child" }
  | { kind: "unknown_market" };

const floorCents = (micros: bigint) => micros / MICRO_PER_CENT * MICRO_PER_CENT;
const ceilCents = (micros: bigint) => divideUp(micros, MICRO_PER_CENT) * MICRO_PER_CENT;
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

interface Open {
  assetId: number;
  child: ChildChoice;
}

/**
 * Each perp leg's asset and child, by leg index, no two legs on one child. A string says why not: an asset
 * Phoenix doesn't list, or no child left.
 */
function opens(basket: Basket, facts: Pick<ChainFacts, "assetIds" | "children">): Map<number, Open> | "unknown_market" | "no_child" {
  const found = new Map<number, Open>();
  const taken = new Set<number>();
  for (const [legIndex, leg] of basket.legs.entries()) {
    if (leg.kind !== "perp") continue;
    const assetId = facts.assetIds.get(leg.symbol);
    if (assetId === undefined) return "unknown_market";
    const child = chooseChild(facts.children.filter((candidate) => !taken.has(candidate.index)), assetId, leg.side);
    if (!child) return "no_child";
    taken.add(child.index);
    found.set(legIndex, { assetId, child });
  }
  return found;
}

/** The SOL this call's legs need in the member's own wallet before they run. */
export function lamportsNeeded(basket: Basket, facts: Omit<ChainFacts, "solQuote">): bigint {
  const chosen = opens(basket, facts);
  return need(basket, facts, typeof chosen === "string" ? [] : [...chosen.values()]);
}

function need(basket: Basket, facts: Omit<ChainFacts, "solQuote">, children: readonly Open[]): bigint {
  const { lamports } = executionConfig;
  let need = lamports.floor;
  for (const leg of basket.legs) {
    if (leg.kind === "event") need += facts.eventPositions.has(eventKey(leg)) ? lamports.eventExistingPosition : lamports.eventNewPosition;
  }
  // Each spot token's account, once: two legs on one mint share it.
  const newSpotAccounts = new Set(basket.legs.flatMap((leg) => (leg.kind === "spot" && !facts.spotAccounts?.has(leg.mint) ? [leg.mint] : [])));
  need += lamports.tokenAccount * BigInt(newSpotAccounts.size);
  // Onboarding and the PHUSD account are once a member; a child is registered once per new slot.
  if (!basket.legs.some((leg) => leg.kind === "perp")) return need;
  if (!facts.phoenixCross) need += lamports.phoenixOnboarding;
  if (!executionConfig.sponsorPaysRent) {
    need += lamports.phoenixChild * BigInt(children.filter(({ child }) => child.register).length);
    if (!facts.phusdAccount) need += lamports.tokenAccount;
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
  if (amount <= gas) return null;
  const sized = sizeBasket(basket, floorCents(amount - gas));
  return sized.kind === "sized" ? [...sized.basket.legs] : null;
}

export function plan(basket: Basket, amountMicros: bigint, facts: ChainFacts): Plan {
  const chosen = opens(basket, facts);
  if (typeof chosen === "string") return { kind: chosen };
  const needLamports = need(basket, facts, [...chosen.values()]);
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
  if (chosen.size && !facts.phoenixCross) steps.push({ kind: "phoenix_onboard", usdcMicros: 0n });
  legs.forEach((leg, legIndex) => {
    const open = chosen.get(legIndex);
    if (leg.kind === "perp" && open) steps.push({ kind: "phoenix_open", usdcMicros: leg.collateral, legIndex, leg, ...open });
  });
  const created = new Set(facts.spotAccounts);
  legs.forEach((leg, legIndex) => {
    if (leg.kind !== "spot") return;
    steps.push({ kind: "jupiter_spot_buy", usdcMicros: leg.usdcMicros, legIndex, leg, newAccount: !created.has(leg.mint) });
    created.add(leg.mint);
  });
  legs.forEach((leg, legIndex) => {
    if (leg.kind === "event") {
      steps.push({ kind: "jupiter_order", usdcMicros: leg.deposit, legIndex, leg, newPosition: !facts.eventPositions.has(eventKey(leg)) });
    }
  });
  return { kind: "plan", steps, legs, gasMicros, needLamports };
}
