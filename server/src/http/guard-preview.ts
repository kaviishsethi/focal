// POST /api/takes/:id/verify: what a call on a take would put where, and whether Bluff's guards would sign it, without
// signing anything. It sizes the take's own card the way a chat call does (sizeBasket), so the legs, the spend and the
// max loss are the numbers execution would start from. Each policy check is read from the policy Privy holds
// (markets-live.ts policySummary and wallets/policy.ts buildPolicy), so a check here passes only while the code still
// says so. A live call re-quotes at execution; this preview never moves money.
import { fadeBasket, formatMoney, keepOnly, marksOf, minimumOf, payoff, sizeBasket } from "../basket/index.ts";
import type { Basket, Catalog, Leg } from "../basket/index.ts";
import { legWhat } from "../bot/voice.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM, buildPolicy, EMBER_PROGRAM, JUPITER_PREDICTION_PROGRAM, JUPITER_SWAP_PROGRAM, PHOENIX_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT,
} from "../wallets/policy.ts";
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
  }
  | {
    kind: "spot"; venue: "jupiter_spot"; label: string; symbol: string; mint: string;
    spendUsd: number; priceUsd: number; estimatedTokens: number;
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
  if (leg.kind === "spot") {
    return {
      kind: "spot", venue: "jupiter_spot", label: legWhat(leg), symbol: leg.symbol, mint: leg.mint, spendUsd: usd(leg.usdcMicros),
      priceUsd: Number(leg.entryPriceMicros) / 1e6, estimatedTokens: Number(leg.estimatedTokensAtomic) / 10 ** leg.decimals,
    };
  }
  return {
    kind: "event", venue: "jupiter", label: legWhat(leg), marketId: leg.marketId, outcome: leg.outcome, depositUsd: usd(leg.deposit),
    averagePriceCents: Number((leg.averagePrice + 5_000n) / 10_000n), estimatedContracts: Number(leg.estimatedContractsMicro) / 1e6,
    maxPayoutUsd: usd(leg.estimatedPayout),
  };
}

const programsFor = (leg: Leg) => (leg.kind === "perp" ? [PHOENIX_PROGRAM, EMBER_PROGRAM]
  : leg.kind === "spot" ? [JUPITER_SWAP_PROGRAM, ASSOCIATED_TOKEN_PROGRAM] : [JUPITER_PREDICTION_PROGRAM]);

type PolicyCondition = { field_source: string; field: string; operator: string; value: unknown };

interface TransferPolicySummary {
  usdcTransferRulesCount: number;
  unscopedTransferRulesCount: number;
  token2022Allowed: boolean;
  systemTransferAllowed: boolean;
}

function programIdsOf(conditions: readonly PolicyCondition[]): string[] {
  const ids: string[] = [];
  for (const condition of conditions) {
    if (condition.field === "programId" && (condition.operator === "eq" || condition.operator === "in")) {
      if (Array.isArray(condition.value)) ids.push(...condition.value.map(String));
      else ids.push(String(condition.value));
    }
  }
  return ids;
}

function hasEq(conditions: readonly PolicyCondition[], field: string, value: string): boolean {
  return conditions.some((condition) => condition.field === field && condition.operator === "eq" && condition.value === value);
}

function isTransferCondition(condition: PolicyCondition): boolean {
  return /^Transfer(Checked)?\b/.test(condition.field) || /^Transfer(Checked)?$/.test(String(condition.value));
}

function isScopedCloseAccount(conditions: readonly PolicyCondition[], programIds: readonly string[]): boolean {
  return programIds.length === 1
    && hasEq(conditions, "programId", TOKEN_PROGRAM)
    && hasEq(conditions, "instructionName", "CloseAccount")
    && hasEq(conditions, "CloseAccount.destination", "{{wallet.address}}")
    && hasEq(conditions, "CloseAccount.authority", "{{wallet.address}}");
}

function isScopedUsdcTransferChecked(method: string, conditions: readonly PolicyCondition[], programIds: readonly string[]): boolean {
  return method === "signAndSendTransaction"
    && programIds.length === 1
    && hasEq(conditions, "programId", TOKEN_PROGRAM)
    && hasEq(conditions, "instructionName", "TransferChecked")
    && hasEq(conditions, "TransferChecked.mint", USDC_MINT)
    && hasEq(conditions, "TransferChecked.authority", "{{wallet.address}}");
}

/** Reads Bluff's live Privy policy directly so transfer and program checks reflect the exact rules Privy holds. */
function inspectTransferPolicy(): TransferPolicySummary {
  const { rules } = buildPolicy();
  let usdcTransferRulesCount = 0;
  let unscopedTransferRulesCount = 0;
  let token2022Allowed = false;
  let systemTransferAllowed = false;

  for (const rule of rules) {
    if (rule.action !== "ALLOW") continue;
    const conditions = rule.conditions as readonly PolicyCondition[];
    const programIds = programIdsOf(conditions);
    if (programIds.length === 0) {
      unscopedTransferRulesCount += 1;
      continue;
    }
    if (programIds.includes(SYSTEM_PROGRAM)) systemTransferAllowed = true;
    if (programIds.includes(TOKEN_2022_PROGRAM)) token2022Allowed = true;

    const touchesTokenProgram = programIds.includes(TOKEN_PROGRAM) || programIds.includes(TOKEN_2022_PROGRAM);
    const touchesTransfer = conditions.some(isTransferCondition);
    if (!touchesTokenProgram && !touchesTransfer) continue;

    if (isScopedCloseAccount(conditions, programIds)) continue;
    if (isScopedUsdcTransferChecked(rule.method, conditions, programIds)) usdcTransferRulesCount += 1;
    else unscopedTransferRulesCount += 1;
  }

  return { usdcTransferRulesCount, unscopedTransferRulesCount, token2022Allowed, systemTransferAllowed };
}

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
        label: `isolated perps up to ${policy.maxLeverage}x`, passed: perps.every((leg) => leg.leverage <= policy.maxLeverage),
        detail: perps.length
          ? `${perps.length} perp ${perps.length === 1 ? "leg" : "legs"} (${perps.map((leg) => `${leg.leverage}x`).join(", ")}), isolated.`
          : "no perp legs.",
      },
      {
        label: "only allowed programs", passed: outside.length === 0,
        detail: outside.length
          ? `needs a program the policy doesn't allow: ${outside.join(", ")}.`
          : `calls only ${needed.map((program) => names.get(program)).join(", ")}: all in the policy.`,
      },
    );
  }
  const transfers = inspectTransferPolicy();
  const solBlocked = !policy.systemTransferAllowed && !transfers.systemTransferAllowed;
  const scopedUsdcOnly = transfers.unscopedTransferRulesCount === 0 && !transfers.token2022Allowed;
  checks.push(
    {
      label: "scoped usdc transfers only",
      passed: scopedUsdcOnly,
      detail: scopedUsdcOnly
        ? transfers.usdcTransferRulesCount === 0
          ? "the policy has no token transfer rules: no usdc or other token can be sent to any wallet."
          : `baskets allow no transfers; the policy's ${transfers.usdcTransferRulesCount} transfer ${transfers.usdcTransferRulesCount === 1 ? "rule is" : "rules are"} scoped to legacy spl usdc TransferChecked for chat-confirmed payments (no other mints).`
        : transfers.token2022Allowed
          ? "the policy allows token-2022."
          : `the policy has ${transfers.unscopedTransferRulesCount} unscoped token transfer ${transfers.unscopedTransferRulesCount === 1 ? "rule" : "rules"}.`,
    },
    {
      label: "no token-2022",
      passed: !transfers.token2022Allowed,
      detail: transfers.token2022Allowed
        ? "the policy allows token-2022."
        : "token-2022 isn't in the policy, so no token-2022 mint can move.",
    },
    {
      label: "no sol transfers",
      passed: solBlocked,
      detail: solBlocked
        ? "the system program isn't in the policy, so no sol can move."
        : "the policy allows the system program.",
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
