// POST /api/takes/:id/verify: what a call on a take would put where, and whether Bluff's guards would sign it, without
// signing anything. It sizes the take's own card the way a chat call does (sizeBasket), so the legs, the spend and the
// max loss are the numbers execution would start from. Each policy check is read from the policy Privy holds
// (markets-live.ts policySummary), so a check here passes only while the code still says so. A live call re-quotes
// at execution; this preview never moves money.
import { fadeBasket, formatMoney, keepOnly, marksOf, minimumOf, payoff, sizeBasket } from "../basket/index.ts";
import type { Basket, Catalog, Leg } from "../basket/index.ts";
import { legWhat } from "../bot/voice.ts";
import { EMBER_PROGRAM, JUPITER_PREDICTION_PROGRAM, PHOENIX_PROGRAM } from "../wallets/policy.ts";
import { usd } from "./dashboard.ts";
import { policySummary } from "./markets-live.ts";

// The JSON contract, copied verbatim into web/src/public-api.ts: change both together.
export type GuardLeg =
  | {
    kind: "perp"; venue: "phoenix"; label: string; symbol: string; side: "long" | "short";
    lots: number; markUsd: number; notionalUsd: number; feeReserveUsd: number; collateralUsd: number; leverage: number;
  }
  | {
    kind: "event"; venue: "jupiter"; label: string; marketId: string; outcome: "yes" | "no";
    depositUsd: number; averagePriceCents: number; estimatedContracts: number; maxPayoutUsd: number;
  };

export interface GuardCheck {
  label: string;
  passed: boolean;
  detail: string;
}

export interface GuardVerificationResponse {
  allowed: boolean;
  /** The first failed check's detail, or why there's no plan at all; null when allowed. */
  refusalReason: string | null;
  side: "call" | "fade";
  requestedUsd: number;
  /** The least this card (or this side of it) takes. */
  minimumUsd: number;
  spendUsd: number;
  /** What stays in the wallet: legs are floored to whole lots and contracts. */
  remainderUsd: number;
  maxLossUsd: number;
  legs: GuardLeg[];
  checks: GuardCheck[];
}

export interface GuardInput {
  side: "call" | "fade";
  amountMicros: bigint;
  dropLeg?: "perp" | "event";
  /** The named wallet's USDC in base units; null when it was named but couldn't be read; absent when none was named. */
  walletUsdcMicros?: bigint | null;
}

/** A plan that can't be made: 409 with the reason. */
export class GuardPlanError extends Error {}

const fadeRefusals: Record<string, string> = {
  stale_prices: "prices are stale right now. try again in a minute.",
  market_closed: "one of this card's markets is closed, so there's no other side to take.",
  market_changed: "one of this card's markets changed its rules, so there's no other side to take.",
};

function guardLeg(leg: Leg): GuardLeg {
  if (leg.kind === "perp") {
    return {
      kind: "perp", venue: "phoenix", label: legWhat(leg), symbol: leg.symbol, side: leg.side, lots: Number(leg.numBaseLots),
      markUsd: Number(leg.mark) / 1e6, notionalUsd: usd(leg.notional), feeReserveUsd: usd(leg.feeReserve), collateralUsd: usd(leg.collateral),
      leverage: leg.leverage,
    };
  }
  return {
    kind: "event", venue: "jupiter", label: legWhat(leg), marketId: leg.marketId, outcome: leg.outcome, depositUsd: usd(leg.deposit),
    averagePriceCents: Number((leg.averagePrice + 5_000n) / 10_000n), estimatedContracts: Number(leg.estimatedContractsMicro) / 1e6,
    maxPayoutUsd: usd(leg.estimatedPayout),
  };
}

const programsFor = (leg: Leg) => (leg.kind === "perp" ? [PHOENIX_PROGRAM, EMBER_PROGRAM] : [JUPITER_PREDICTION_PROGRAM]);

/** The basket a call or fade at `input` would size: the card, its other side, or one kind of its legs. */
function sideOf(card: Basket, input: GuardInput, fresh: Catalog, now: number): Basket {
  let basket = card;
  if (input.side === "fade") {
    const faded = fadeBasket(card, fresh, now);
    if (faded.kind === "none") throw new GuardPlanError(fadeRefusals[faded.reason] ?? "there's no other side to take right now.");
    basket = faded.basket;
  }
  if (input.dropLeg) {
    const keep = input.dropLeg === "perp" ? "event" : "perp";
    const kept = keepOnly(basket, keep);
    if (!kept || kept === basket) throw new GuardPlanError(`this card has no ${input.dropLeg} leg to drop.`);
    basket = kept;
  }
  return basket;
}

/** Sizes the plan and checks it against the guards. Throws GuardPlanError when there's no plan to check. */
export function previewGuards(card: Basket, input: GuardInput, fresh: Catalog, now: number): GuardVerificationResponse {
  const basket = sideOf(card, input, fresh, now);
  const policy = policySummary();
  const allowed = new Set(policy.allowedPrograms.map(({ programId }) => programId));
  const names = new Map(policy.allowedPrograms.map(({ programId, name }) => [programId, name]));
  const minimum = minimumOf(basket);
  const sized = sizeBasket(basket, input.amountMicros);
  const checks: GuardCheck[] = [{
    label: "at or above the card's minimum", passed: sized.kind === "sized",
    detail: sized.kind === "sized"
      ? `${formatMoney(input.amountMicros)} clears the ${formatMoney(minimum)} minimum.`
      : `the least this takes is ${formatMoney(minimum)}.`,
  }];

  let spent = 0n;
  let maxLoss = 0n;
  let legs: Leg[] = [];
  if (sized.kind === "sized") {
    legs = [...sized.basket.legs];
    spent = sized.spentMicros;
    maxLoss = payoff(sized.basket, marksOf(fresh)).maxLossMicros;
    const perps = legs.filter((leg) => leg.kind === "perp");
    const needed = [...new Set(legs.flatMap(programsFor))];
    const outside = needed.filter((program) => !allowed.has(program));
    checks.push(
      {
        label: "spends no more than the amount called", passed: spent <= input.amountMicros,
        detail: `${formatMoney(spent)} of ${formatMoney(input.amountMicros)} goes in; ${formatMoney(input.amountMicros - spent)} stays in the wallet.`,
      },
      {
        label: "max loss is what goes in", passed: maxLoss <= spent,
        detail: `the most this can lose is ${formatMoney(maxLoss)}.`,
      },
      {
        label: `${policy.maxLeverage}x perps only`, passed: perps.every((leg) => leg.leverage <= policy.maxLeverage),
        detail: perps.length ? `${perps.length} perp ${perps.length === 1 ? "leg" : "legs"} at ${policy.maxLeverage}x, isolated.` : "no perp legs.",
      },
      {
        label: "only allowed programs", passed: outside.length === 0,
        detail: outside.length
          ? `needs a program the policy doesn't allow: ${outside.join(", ")}.`
          : `calls only ${needed.map((program) => names.get(program)).join(", ")}: all in the policy.`,
      },
    );
  }
  checks.push(
    {
      label: "no token transfers", passed: policy.transferRulesCount === 0,
      detail: policy.transferRulesCount === 0
        ? "the policy has no transfer rule: no usdc or other token can be sent to any wallet."
        : `the policy has ${policy.transferRulesCount} transfer ${policy.transferRulesCount === 1 ? "rule" : "rules"}.`,
    },
    {
      label: "no sol transfers", passed: !policy.systemTransferAllowed,
      detail: policy.systemTransferAllowed ? "the policy allows the system program." : "the system program isn't in the policy, so no sol can move.",
    },
  );
  if (input.walletUsdcMicros !== undefined && sized.kind === "sized") {
    const held = input.walletUsdcMicros;
    checks.push(held === null
      ? { label: "wallet holds the usdc", passed: false, detail: "couldn't read the wallet's usdc right now." }
      : { label: "wallet holds the usdc", passed: held >= spent, detail: `the wallet has ${formatMoney(held)} usdc for ${formatMoney(spent)}.` });
  }

  const failed = checks.find((check) => !check.passed);
  return {
    allowed: failed === undefined, refusalReason: failed?.detail ?? null, side: input.side,
    requestedUsd: usd(input.amountMicros), minimumUsd: usd(minimum), spendUsd: usd(spent),
    remainderUsd: sized.kind === "sized" ? usd(input.amountMicros - spent) : usd(input.amountMicros), maxLossUsd: usd(maxLoss),
    legs: legs.map(guardLeg), checks,
  };
}
