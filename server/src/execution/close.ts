// Closing a member's held basket on its close confirmation: every leg the open confirmation still
// holds comes off, each the one way it can, and each close is recorded once (execution_closes) with
// what came back. Nothing is ever re-signed: the run is claimed once by run.ts, each signature goes
// through the guard against the close confirmation's zero reservation, and a run a stop interrupted
// only reports what it recorded.
//
//   Phoenix perp: the child's live position from the chain, a reduce-only fill-or-kill order for this
//     basket's lots at the close limit (the mark less, or plus, the open's own 1% buffer, on a tick),
//     and, when those are the child's last lots, the sweep of its collateral back to cross, sponsored.
//     Two same-side baskets can share a child (plan.ts): closing one leaves the other's lots and
//     collateral where they are. Landed means every lot filled.
//   Jupiter event, open market: a keeper-filled sale of exactly the contracts held, at no less than
//     the held side's bid less the open's own slippage bound.
//   Jupiter event, resolved: the winning side is claimed; a losing side is recorded as worth nothing,
//     with nothing to sign.
//   Spot: one Jupiter swap of the tokens this basket holds (no more than the member's account for that
//     mint holds now) back into the member's USDC account, sponsored, its quote held against the token's
//     price when one is fresh. Landed means the swap filled.
//
// Proceeds and P&L are integer micro-USD from code, valued the way tracking values a held leg: a
// perp at the mark it closed against (tracking/value.ts perpValue), a sale at the bid, a claim at $1
// a contract, a spot sale at Jupiter's quoted USDC out. The fill can differ from that, never past the limit, so a live close that priced a
// perp or a sale says its P&L is an estimate.
//
// Every signature has its close attempt (storage.ts), written with its reservation in one
// transaction before signing and carrying the close it records: its signature as soon as there is
// one, its landing once proven, and the execution_closes row in the same write as a landing (for a
// sale, its fill). A run a stop interrupted settles its attempts from Privy and the chain
// (reconcile.ts settleCloseAttempts), never signing again, then reports.
//
// Left out on purpose: withdrawing a swept perp's PhUsd back to USDC (Phoenix's cross account keeps
// it, as phoenix.ts P2 says), parsing fills from the landed transaction, and retries. The guard (wallets/sign.ts) checks each
// leg's step (phoenix_close, jupiter_sell, jupiter_claim, jupiter_spot_sell) against its own zero
// reservation on the close confirmation, so no close moves USDC out. A basket closes its perps first,
// each from its own child, then its events, then its spot holdings.
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { config as basketConfig } from "../basket/index.ts";
import type { PerpMarket, SpotMarket } from "../basket/index.ts";
import { BPS } from "../basket/config.ts";
import { divideUp } from "../basket/money.ts";
import type { BasketClose, CloseOutcome } from "../bot/executor.ts";
import { readBasket } from "../bot/storage.ts";
import { parseMarketState, perpValue } from "../tracking/value.ts";
import { pathSegment } from "../venues/http.ts";
import { spotToken } from "../venues/spot.ts";
import { JUPUSD_MINT, PHUSD_MINT, TOKEN_PROGRAM, USDC_MINT } from "../wallets/policy.ts";
import { associatedTokenAccount } from "../wallets/sign.ts";
import type { Signer } from "../wallets/sign.ts";
import type { MemberWallet, WalletStorage } from "../wallets/storage.ts";
import { awaitLanding, compile, computeBudget } from "./chain.ts";
import type { Chain } from "./chain.ts";
import { executionConfig } from "./config.ts";
import { unitsFor } from "./gas.ts";
import {
  checkClaimOrder, checkSellOrder, createClaimOrder, createSellOrder, execute, livePosition, memberSignature, orderStatus, resolveLookupAccounts, withMemberSignature,
} from "./jupiter.ts";
import type { FillStatus, JupiterTrading } from "./jupiter.ts";
import { childFacts, closeInstructions, crossCollateral, traderAccount, withdrawInstructions } from "./phoenix.ts";
import type { PhoenixApi, PhoenixKeys, PhoenixMarket } from "./phoenix.ts";
import { settleCloseAttempts } from "./reconcile.ts";
import { buildJupUsdToUsdc, buildSpotSell, sellQuoteHolds } from "./spot.ts";
import type { SpotSwapApi } from "./spot.ts";
import type { ReconcileDeps } from "./reconcile.ts";
import { atomically } from "./storage.ts";
import type { BasketPosition, CloseAttemptDetail, ClosedPosition, ExecutionStorage } from "./storage.ts";

/** The same 1% buffer an open's limit takes from the mark (basket config perp.limitBps). */
export const closeSlippageBps = basketConfig.perp.limitBps;

/**
 * A close's price limit on a tick: closing a long sells at no less than the mark less the buffer,
 * rounded down; closing a short buys at no more than the mark plus it, rounded up.
 */
export function closePriceLimit(side: "long" | "short", mark: bigint, tickSize: number, baseLotsDecimals: number, slippageBps: bigint = closeSlippageBps): bigint {
  if (mark <= 0n || slippageBps < 0n || slippageBps >= BPS) throw new Error("No close limit without a mark");
  const tick = BigInt(tickSize) * 10n ** BigInt(baseLotsDecimals);
  const limit = side === "long"
    ? mark * (BPS - slippageBps) / (BPS * tick) * tick
    : divideUp(mark * (BPS + slippageBps), BPS * tick) * tick;
  if (limit <= 0n) throw new Error("The close limit rounds to zero");
  return limit;
}

/** The ref a close confirmation is recorded under, so its zero reservation never counts against the open's amount. */
export const closeRef = (openConfirmationId: number) => `close:${openConfirmationId}`;

export interface CloseDeps {
  db: DatabaseSync;
  wallets: WalletStorage;
  execution: ExecutionStorage;
  signer: Signer;
  chain: Chain;
  phoenix: PhoenixApi;
  jupiter: JupiterTrading;
  /** Phoenix perps with a fresh mark, for a leg the close didn't price. */
  perps(now: number): readonly PerpMarket[];
  /** Jupiter's swap build for spot sales; without it a spot holding doesn't close. */
  spotSwap?: SpotSwapApi;
  /** Spot tokens with their prices (unpriced when stale), for a spot sale's quote check. */
  spots?(now: number): readonly SpotMarket[];
  /** Holds the member's wallet for its Phoenix closes, so no open reads the children in between. */
  lockWallet(wallet: string): Promise<() => void>;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
  logger?: Pick<Console, "info" | "warn">;
}

/** How one leg's close ended. missing: the chain holds nothing for it. */
type LegEnd = "closed" | "not_closed" | "unsure" | "missing";

interface Context {
  deps: CloseDeps;
  close: BasketClose;
  member: MemberWallet;
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
  logger: Pick<Console, "info" | "warn">;
}

/** Closes what the open confirmation still holds. run.ts claims the run first, so this runs once. */
export async function closeLiveBasket(deps: CloseDeps, close: BasketClose): Promise<CloseOutcome> {
  const { db, wallets, execution } = deps;
  const ctx = { deps, close, now: deps.now ?? Date.now, sleep: deps.sleep ?? ((ms: number) => delay(ms)), logger: deps.logger ?? console };
  const member = wallets.member(close.handle);
  if (!member || !confirmed(db, close)) return { kind: "failed" };
  const held = execution.openPositionsFor(close.handle).filter((position) => position.confirmationId === close.openConfirmationId);
  if (!held.length) return { kind: "nothing_open" };

  const run: Context = { ...ctx, member };
  const ends = new Map<number, LegEnd>();
  const perps = held.filter((position) => position.venue === "phoenix");
  if (perps.length) {
    const release = await deps.lockWallet(member.address);
    try {
      const venue = await Promise.all([deps.phoenix.keys(), deps.phoenix.markets()]).catch(() => null);
      for (const position of perps) {
        ends.set(position.id, venue ? await guarded(run, (reserve) => closePerp(run, position, venue[0], venue[1], reserve)) : "not_closed");
      }
    } finally {
      release();
    }
  }
  for (const position of held.filter((p) => p.venue === "jupiter")) ends.set(position.id, await guarded(run, (reserve) => closeEvent(run, position, reserve)));
  for (const position of held.filter((p) => p.venue === "jupiter_spot")) ends.set(position.id, await guarded(run, (reserve) => closeSpot(run, position, reserve)));
  return outcome(run, held, ends);
}

/** After a stop: settle what this close confirmation signed, from Privy and the chain, then report. Never signs. */
export async function resumeClose(deps: ReconcileDeps, close: Pick<BasketClose, "confirmationId" | "handle">, watchMs: number): Promise<CloseOutcome> {
  const { wallets, execution, now = Date.now } = deps;
  for (const found of execution.closeAttempts(close.confirmationId)) {
    // Reserved but never claimed: nothing was signed, and nothing will be now.
    if (wallets.reservation(found.reservationId)?.state !== "pending" || !wallets.claim(found.reservationId)) continue;
    atomically(execution.db, () => {
      wallets.settle(found.reservationId, "rejected", now());
      execution.updateCloseAttempt(found.reservationId, { landing: "not_landed" }, now());
    });
  }
  await settleCloseAttempts(deps, execution.closeAttempts(close.confirmationId), watchMs);
  return closeReport(execution, close);
}

/** What this close confirmation recorded, never a new signature. */
export function closeReport(execution: ExecutionStorage, close: Pick<BasketClose, "confirmationId" | "handle">): CloseOutcome {
  const done = execution.closedPositions(close.handle).filter((c) => c.confirmationId === close.confirmationId);
  const attempts = execution.closeAttempts(close.confirmationId);
  const recorded = new Set(done.map((c) => c.positionId));
  const unsure = attempts.some((a) => !recorded.has(a.positionId) && a.landing !== "not_landed" && a.detail.fill !== "failed");
  if (!done.length) return { kind: attempts.length && !unsure ? "failed" : "ambiguous" };
  const lines = [...estimate(execution, close.confirmationId, done), ...unsure ? ["not sure about the rest yet. checking."] : []];
  return { kind: "done", ...totals(done), ...lines.length ? { lines } : {} };
}

/** A live close's P&L is an estimate wherever it priced a perp at the mark or a sale at the bid. */
function estimate(execution: ExecutionStorage, confirmationId: number, closes: readonly ClosedPosition[]): string[] {
  const recorded = new Set(closes.map((c) => c.positionId));
  const steps = new Set(execution.closeAttempts(confirmationId).filter((a) => recorded.has(a.positionId) && a.landing === "landed").map((a) => a.detail.step));
  const prices = [
    ...steps.has("phoenix_close") ? ["the mark"] : [], ...steps.has("jupiter_sell") ? ["the bid"] : [],
    ...steps.has("jupiter_spot_sell") ? ["the swap quote"] : [],
  ];
  return prices.length ? [`est. at ${prices.join(" and ")}. the fill can differ.`] : [];
}

// -----------------------------------------------------------------------------------------------

/** The open confirmation is this member's call on this card, and the close confirmation is theirs too. */
function confirmed(db: DatabaseSync, close: BasketClose): boolean {
  const select = db.prepare("SELECT handle, kind, ref FROM money_confirmations WHERE id = ?");
  const open = select.get(close.openConfirmationId);
  const closing = select.get(close.confirmationId);
  return open !== undefined && open.handle === close.handle && open.kind === "basket" && open.ref === close.offerId
    && closing !== undefined && closing.handle === close.handle && closing.kind === "basket" && closing.ref === closeRef(close.openConfirmationId);
}

const totals = (closes: readonly { spentMicros: bigint; proceedsMicros: bigint }[]) => {
  const spentMicros = closes.reduce((sum, c) => sum + c.spentMicros, 0n);
  const proceedsMicros = closes.reduce((sum, c) => sum + c.proceedsMicros, 0n);
  return { spentMicros, proceedsMicros, realizedPnlMicros: proceedsMicros - spentMicros };
};

function outcome(run: Context, held: readonly BasketPosition[], ends: ReadonlyMap<number, LegEnd>): CloseOutcome {
  const { execution, db } = run.deps;
  const closes = execution.closedPositions(run.close.handle).filter((c) => c.confirmationId === run.close.confirmationId);
  const basket = readBasket(db, run.close.offerId);
  const name = (position: BasketPosition) => {
    if (position.venue === "phoenix") return `${position.side} ${position.market.toLowerCase()}`;
    if (position.venue === "jupiter_spot") return `the ${spotToken(position.market)?.symbol.toLowerCase() ?? "spot"} you bought`;
    const leg = basket?.legs.find((l) => l.kind === "event" && l.marketId === position.market && l.outcome === position.side);
    return leg?.kind === "event" ? `${position.side} on ${leg.description.toLowerCase()}` : `the ${position.side} leg`;
  };
  const named = (end: LegEnd) => held.filter((position) => ends.get(position.id) === end).map(name);
  const [closed, open, unsure, missing] = [named("closed"), named("not_closed"), named("unsure"), named("missing")];
  const partial = closed.length > 0 && closed.length < held.length;
  const lines = [
    ...closes.length ? estimate(execution, run.close.confirmationId, closes) : [],
    ...partial ? [`${joined(closed)} is out.`] : [],
    ...open.length ? [`${joined(open)} didn't close. still yours.`] : [],
    ...unsure.length ? [`not sure about ${joined(unsure)} yet. checking.`] : [],
    ...missing.length ? [`${joined(missing)} isn't on chain anymore.`] : [],
  ];
  const withLines = lines.length ? { lines } : {};
  if (closes.length) return { kind: "done", ...totals(closes), ...withLines };
  return { kind: unsure.length ? "ambiguous" : "failed", ...withLines };
}

const joined = (names: readonly string[]) =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** What one close signature would record: the position, what it comes to, and the IDs reconciling needs. */
interface AttemptPlan {
  position: BasketPosition;
  proceedsMicros: bigint;
  exitPriceMicros: bigint;
  detail: CloseAttemptDetail;
}

/**
 * Takes the close confirmation's zero reservation right before signing, with the attempt in the same
 * transaction: the reservation's ID, or null when the guard won't.
 */
type Reserve = (plan: AttemptPlan) => number | null;

/** Runs one leg's close. If it throws, a reservation never claimed goes back; one that was signed may have moved. */
async function guarded(run: Context, work: (reserve: Reserve) => Promise<LegEnd>): Promise<LegEnd> {
  const { db, wallets, execution } = run.deps;
  let reservationId: number | null = null;
  const reserve = (plan: AttemptPlan) => {
    const result = atomically(db, () => {
      const reserved = wallets.reserve(run.close.confirmationId, 0n, run.now());
      if (reserved.ok) {
        execution.addCloseAttempt({
          reservationId: reserved.reservation.id, openConfirmationId: run.close.openConfirmationId, closeConfirmationId: run.close.confirmationId,
          ...plan, at: run.now(),
        });
      }
      return reserved;
    });
    if (!result.ok) {
      run.logger.warn("close not reserved", { confirmationId: run.close.confirmationId, reason: result.reason });
      return null;
    }
    reservationId = result.reservation.id;
    return reservationId;
  };
  try {
    return await work(reserve);
  } catch {
    run.logger.warn("live close failed", { confirmationId: run.close.confirmationId });
    if (reservationId === null) return "not_closed";
    const state = wallets.reservation(reservationId)?.state;
    if (state === "pending" && wallets.claim(reservationId)) wallets.settle(reservationId, "rejected", run.now());
    const moved = state !== "pending" && state !== "rejected";
    execution.updateCloseAttempt(reservationId, { landing: moved ? "unknown" : "not_landed" }, run.now());
    return moved ? "unsure" : "not_closed";
  }
}

/** Keeps an attempt's signature the moment there is one, so a stop after it can still prove it. */
function signedAs(run: Context, reservationId: number, signature: string): void {
  run.deps.execution.updateCloseAttempt(reservationId, { signature }, run.now());
}

/**
 * Writes how an attempt ended: a close lands and records its execution_closes row in the same
 * transaction; a refusal or a proven non-landing is not_landed; anything else stays unknown.
 */
function settled<E extends "closed" | "not_closed" | "unsure">(run: Context, reservationId: number, end: E): E {
  const { db, execution } = run.deps;
  atomically(db, () => {
    execution.updateCloseAttempt(reservationId, { landing: end === "closed" ? "landed" : end === "not_closed" ? "not_landed" : "unknown" }, run.now());
    if (end === "closed") execution.closeFromAttempt(reservationId, run.now());
  });
  return end;
}

/** Signs through the guard; a refusal moved nothing, an ambiguous one may have. */
async function signed<T>(sign: () => Promise<T>): Promise<T | "not_closed" | "unsure"> {
  try {
    return await sign();
  } catch (error) {
    return (error as { code?: unknown })?.code === "ambiguous" ? "unsure" : "not_closed";
  }
}

const landing = (run: Context, signature: string, lastValidBlockHeight: bigint) => awaitLanding(run.deps.chain, signature, {
  lastValidBlockHeight, timeoutMs: executionConfig.landingTimeoutMs, pollMs: executionConfig.pollMs, now: run.now, sleep: run.sleep,
});

/** A close with nothing to sign: a losing side, worth nothing. */
function record(run: Context, position: BasketPosition, proceedsMicros: bigint, exitPriceMicros: bigint, signature: string): "closed" {
  run.deps.execution.recordClose({
    positionId: position.id, confirmationId: run.close.confirmationId, handle: position.handle, venue: position.venue,
    market: position.market, side: position.side, spentMicros: position.spentMicros, proceedsMicros,
    realizedPnlMicros: proceedsMicros - position.spentMicros, exitPriceMicros, signature, closedAt: run.now(),
  });
  return "closed";
}

/** The mark a perp entered at: its open plan's, the way tracking reads it. */
function entryOf(run: Context, position: BasketPosition): bigint | undefined {
  const { execution } = run.deps;
  const plan = execution.run(position.confirmationId)?.plan as { legs?: { kind: string; mark?: bigint }[] } | null | undefined;
  const legIndex = execution.steps(position.confirmationId).find((step) => step.signature === position.signature)?.legIndex;
  const leg = legIndex === null || legIndex === undefined ? undefined : plan?.legs?.[legIndex];
  return leg?.kind === "perp" && typeof leg.mark === "bigint" ? leg.mark : undefined;
}

async function closePerp(
  run: Context, position: BasketPosition, keys: PhoenixKeys, markets: readonly PhoenixMarket[],
  reserve: Reserve,
): Promise<LegEnd> {
  const { chain, signer } = run.deps;
  const member = run.member.address;
  const market = markets.find((m) => m.symbol === position.market);
  const side = position.side;
  const entry = entryOf(run, position);
  const mark = run.close.markPrices?.get(position.market) ?? run.deps.perps(run.now()).find((m) => m.symbol === position.market)?.mark ?? null;
  if (!market || position.childIndex === null || (side !== "long" && side !== "short") || entry === undefined || mark === null || mark <= 0n) {
    return "not_closed";
  }
  // The child's live position: the chain decides how many lots there are to close.
  const [data] = await chain.accounts([await traderAccount(member, position.childIndex)]);
  const lots = childFacts([data ?? null])[0]!.positions.find((p) => p.assetId === market.assetId)?.baseLots ?? 0n;
  if (lots === 0n) return "missing";
  if ((lots > 0n) !== (side === "long")) return "not_closed";
  // A child two baskets share holds both: close only this basket's lots, and sweep only the last of them.
  const live = lots < 0n ? -lots : lots;
  const closing = live > position.size ? position.size : live;
  const sweep = live <= position.size;
  const priceLimit = closePriceLimit(side, mark, market.tickSize, market.baseLotsDecimals);
  const instructions = await closeInstructions({
    member, keys, market, childIndex: position.childIndex, positionLots: lots < 0n ? -closing : closing, priceLimit, sweep,
  });
  const proceeds = perpValue(
    { kind: "perp", symbol: position.market, side, numBaseLots: closing, entry, collateral: position.spentMicros },
    { mark, baseLotsDecimals: market.baseLotsDecimals },
  ) ?? 0n;
  const table = executionConfig.phoenix.lookupTable;
  const lookupTables = { [table]: await chain.lookupTable(table) };
  const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
  const withUnits = (units: number) => compile({
    feePayer: member, blockhash, lastValidBlockHeight, lookupTables, keepStatic: [USDC_MINT, PHUSD_MINT],
    instructions: [...computeBudget(units, executionConfig.phoenix.computeUnitPriceMicroLamports), ...instructions],
  });
  const units = await unitsFor(chain, withUnits(executionConfig.maxComputeUnits), executionConfig.phoenix.fallbackComputeUnits);
  const id = reserve({
    position, proceedsMicros: proceeds, exitPriceMicros: mark,
    detail: { step: "phoenix_close", blockhash, lastValidBlockHeight: String(lastValidBlockHeight) },
  });
  if (id === null) return "not_closed";
  const sent = await signed(() => signer.signAndSend(id, withUnits(units), { sponsor: true, step: { kind: "phoenix_close" } }));
  if (typeof sent === "string") return settled(run, id, sent);
  if (!sent.signature) return settled(run, id, "unsure");
  signedAs(run, id, sent.signature);
  // Our own blockhash, so its expiry is proof. Fill or kill: landed means every lot closed.
  const landed = await landing(run, sent.signature, lastValidBlockHeight);
  const end = settled(run, id, landed === "landed" ? "closed" : landed === "unknown" ? "unsure" : "not_closed");
  // When the child swept back to cross, withdraw free cross collateral straight back to wallet USDC.
  if (end === "closed" && sweep && keys.withdrawQueue) {
    await withdrawCrossToUsdc(run, keys);
  }
  return end;
}

/** Best-effort post-close sweep of free Phoenix cross collateral straight back into the member's USDC wallet. */
async function withdrawCrossToUsdc(run: Context, keys: PhoenixKeys): Promise<void> {
  const { chain, wallets, signer } = run.deps;
  const member = run.member.address;
  let reservationId: number | null = null;
  try {
    const [raw] = await chain.accounts([await traderAccount(member, 0)]);
    const amount = crossCollateral(raw ?? null);
    if (amount <= 0n) return;
    const instructions = await withdrawInstructions({ member, keys, amount });
    const table = executionConfig.phoenix.lookupTable;
    const lookupTables = { [table]: await chain.lookupTable(table) };
    // The member's own token accounts stay static so the guard can check them; Phoenix's table holds them too.
    const keepStatic = [USDC_MINT, PHUSD_MINT, TOKEN_PROGRAM,
      await associatedTokenAccount(member, USDC_MINT), await associatedTokenAccount(member, PHUSD_MINT), await traderAccount(member, 0)];
    const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
    const withUnits = (units: number) => compile({
      feePayer: member, blockhash, lastValidBlockHeight, lookupTables, keepStatic,
      instructions: [...computeBudget(units, executionConfig.phoenix.computeUnitPriceMicroLamports), ...instructions],
    });
    const units = await unitsFor(chain, withUnits(executionConfig.maxComputeUnits), executionConfig.phoenix.fallbackComputeUnits);
    const reserved = wallets.reserve(run.close.confirmationId, 0n, run.now());
    if (!reserved.ok) return;
    reservationId = reserved.reservation.id;
    const sent = await signer.signAndSend(reservationId, withUnits(units), { sponsor: true, step: { kind: "phoenix_withdraw" } });
    if (sent.signature) await landing(run, sent.signature, lastValidBlockHeight);
  } catch (error) {
    if (reservationId !== null && wallets.reservation(reservationId)?.state === "pending" && wallets.claim(reservationId)) {
      wallets.settle(reservationId, "rejected", run.now());
    }
    run.logger.warn("phoenix cross withdraw skipped", { confirmationId: run.close.confirmationId, error: error instanceof Error ? error.message : String(error) });
  }
}

/** Best-effort post-close swap of Jupiter prediction's JupUSD payout back into wallet USDC. */
async function swapJupUsdToUsdc(run: Context): Promise<void> {
  const { chain, wallets, signer, spotSwap } = run.deps;
  if (!spotSwap) return;
  const member = run.member.address;
  let reservationId: number | null = null;
  try {
    const balance = await chain.tokenBalance(await associatedTokenAccount(member, JUPUSD_MINT));
    if (balance === null || balance <= 0n) return;
    const built = await buildJupUsdToUsdc({ api: spotSwap, chain, member, amount: balance });
    const reserved = wallets.reserve(run.close.confirmationId, 0n, run.now());
    if (!reserved.ok) return;
    reservationId = reserved.reservation.id;
    const sent = await signer.signAndSend(reservationId, built.transaction, { sponsor: true, step: { kind: "jupiter_jupusd_sell" } });
    if (sent.signature) {
      await awaitLanding(chain, sent.signature, {
        timeoutMs: executionConfig.landingTimeoutMs, pollMs: executionConfig.pollMs, now: run.now, sleep: run.sleep,
      });
    }
  } catch (error) {
    if (reservationId !== null && wallets.reservation(reservationId)?.state === "pending" && wallets.claim(reservationId)) {
      wallets.settle(reservationId, "rejected", run.now());
    }
    run.logger.warn("jupusd to usdc swap skipped", { confirmationId: run.close.confirmationId, error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Sells a spot holding back to USDC: the tokens this basket holds, never more than the member's account holds now (a
 * fill can come in under the quote). Proceeds are Jupiter's quoted USDC out, held against the token's fresh price.
 */
async function closeSpot(run: Context, position: BasketPosition, reserve: Reserve): Promise<LegEnd> {
  const { chain, signer, spotSwap } = run.deps;
  const token = spotToken(position.market);
  if (!token || !spotSwap || position.side !== "buy") return "not_closed";
  const member = run.member.address;
  const balance = await chain.tokenBalance(await associatedTokenAccount(member, token.mint, token.tokenProgram));
  if (balance === null || balance <= 0n) return "missing";
  const selling = balance < position.size ? balance : position.size;
  const given = run.close.spotPrices?.get(token.mint);
  const price = given ?? run.deps.spots?.(run.now()).find((market) => market.mint === token.mint)?.priceMicros ?? null;
  const built = await buildSpotSell({ api: spotSwap, chain, member, mint: token.mint, tokensAtomic: selling });
  if (price !== null && price > 0n && !sellQuoteHolds(selling, price, token.decimals, built.outAmount)) {
    run.logger.warn("spot sale refused before signing", { confirmationId: run.close.confirmationId, reason: "quote" });
    return "not_closed";
  }
  const id = reserve({
    position, proceedsMicros: built.outAmount, exitPriceMicros: built.outAmount * 10n ** BigInt(token.decimals) / selling,
    detail: { step: "jupiter_spot_sell" },
  });
  if (id === null) return "not_closed";
  const sent = await signed(() => signer.signAndSend(id, built.transaction, { sponsor: true, step: { kind: "jupiter_spot_sell", mint: token.mint } }));
  if (typeof sent === "string") return settled(run, id, sent);
  if (!sent.signature) return settled(run, id, "unsure");
  signedAs(run, id, sent.signature);
  // Privy broadcast it and may have replaced the blockhash, so only a landing or a failure is proof here.
  const landed = await awaitLanding(chain, sent.signature, {
    timeoutMs: executionConfig.landingTimeoutMs, pollMs: executionConfig.pollMs, now: run.now, sleep: run.sleep,
  });
  return settled(run, id, landed === "landed" ? "closed" : landed === "failed" ? "not_closed" : "unsure");
}

/** The held side's bid and whether its market resolved: the close's own prices, or Jupiter's market read. */
async function eventState(run: Context, position: BasketPosition): Promise<{ bidMicros: bigint | null; resolved?: "yes" | "no" } | null> {
  const given = run.close.eventPrices?.get(position.market);
  if (given) return given;
  const path = pathSegment(position.market);
  if (!path) return null;
  const sent = await run.deps.jupiter.trade("GET", `/markets/${path}`);
  if (sent.kind !== "response" || sent.status !== 200) return null;
  const state = parseMarketState(sent.body, position.market, run.now());
  if (state.kind === "resolved") return { bidMicros: null, resolved: state.result };
  if (state.kind !== "open") return null;
  return { bidMicros: state[position.side as "yes" | "no"]?.bid ?? null };
}

async function closeEvent(run: Context, position: BasketPosition, reserve: Reserve): Promise<LegEnd> {
  const { contractScale, payoutPerContract, maxSlippage } = basketConfig.event;
  const outcome = position.side;
  if (outcome !== "yes" && outcome !== "no") return "not_closed";
  const state = await eventState(run, position);
  if (!state) return "not_closed";
  if (state.resolved && state.resolved !== outcome) return record(run, position, 0n, 0n, "");
  const stepPositionPubkey = run.deps.execution.steps(position.confirmationId).find((s) => s.signature === position.signature)?.detail.positionPubkey;
  const live = await livePosition(run.deps.jupiter, run.member.address, position.market, outcome).catch(() => null);
  const positionPubkey = live?.positionPubkey ?? stepPositionPubkey;
  if (state.resolved) {
    if (!positionPubkey) return "not_closed";
    const build = await createClaimOrder(run.deps.jupiter, run.member.address, positionPubkey);
    if ("refused" in build || !checkClaimOrder(build, run.member.address, positionPubkey).ok) return "not_closed";
    const sent = await signAndExecute(run, build, () => reserve({
      position, proceedsMicros: position.size * payoutPerContract / contractScale, exitPriceMicros: payoutPerContract,
      detail: { step: "jupiter_claim", blockhash: build.blockhash, lastValidBlockHeight: String(build.lastValidBlockHeight) },
    }), "jupiter_claim");
    if (typeof sent === "string") return sent;
    const end = settled(run, sent.id, "closed");
    await swapJupUsdToUsdc(run);
    return end;
  }
  if (live && live.contractsMicro <= 0n) return "missing";
  const selling = live && live.contractsMicro < position.size ? live.contractsMicro : position.size;
  const bid = state.bidMicros;
  if (bid === null || bid <= maxSlippage) return "not_closed";
  // Jupiter sets its own sell floor up to 25% below bid (maxSlippageBps=2500); guard against extreme dumps without rejecting Jupiter's default bound.
  const slippageFloor = bid - maxSlippage;
  const pctFloor = bid * 70n / 100n;
  const minSellPriceUsd = pctFloor < slippageFloor ? pctFloor : slippageFloor;
  const leg = {
    marketId: position.market, outcome, contractsMicro: selling, minSellPriceUsd,
    ...(positionPubkey ? { positionPubkey } : {}),
  } as const;
  const build = await createSellOrder(run.deps.jupiter, run.member.address, leg);
  const checked = "refused" in build ? null : await checkSellOrder(build, leg, run.member.address);
  if ("refused" in build || !checked?.ok) {
    run.logger.warn("jupiter sale refused before signing", { confirmationId: run.close.confirmationId, reason: "refused" in build ? build.refused : checked?.ok === false ? checked.reason : "" });
    return "not_closed";
  }
  const sent = await signAndExecute(run, build, () => reserve({
    position, proceedsMicros: selling * bid / contractScale, exitPriceMicros: bid,
    detail: { step: "jupiter_sell", blockhash: build.blockhash, lastValidBlockHeight: String(build.lastValidBlockHeight), orderPubkey: checked.orderPubkey },
  }), "jupiter_sell");
  if (typeof sent === "string") return sent;
  const fill = await awaitFill(run, checked.orderPubkey);
  if (fill === "filled") {
    run.deps.execution.updateCloseAttempt(sent.id, { detail: { fill } }, run.now());
    const end = settled(run, sent.id, "closed");
    await swapJupUsdToUsdc(run);
    return end;
  }
  // Landed, but a keeper hasn't filled it (or it failed): the attempt says so, and no close is recorded.
  run.deps.execution.updateCloseAttempt(sent.id, { landing: "landed", detail: { fill: fill === "failed" ? "failed" : "pending" } }, run.now());
  return fill === "failed" ? "not_closed" : "unsure";
}

/**
 * Signs a Jupiter-built transaction through the guard, puts the member's signature in, submits it and
 * watches it land. Landed: the attempt's reservation, for the caller to settle; otherwise settled here.
 */
async function signAndExecute(
  run: Context, build: { transaction: string; context: Record<string, unknown>; lastValidBlockHeight: bigint },
  reserve: () => number | null, step: "jupiter_sell" | "jupiter_claim",
): Promise<{ id: number } | "not_closed" | "unsure"> {
  const { signer, jupiter } = run.deps;
  const id = reserve();
  if (id === null) return "not_closed";
  const resolved = await resolveLookupAccounts(run.deps.chain, build.transaction);
  const sent = await signed(() => signer.signOnly(id, build.transaction, { kind: step }, resolved));
  if (typeof sent === "string") return settled(run, id, sent);
  let final: string;
  try {
    final = withMemberSignature(build.transaction, sent.signedTransaction, run.member.address);
  } catch {
    // Privy signed another message, which can never land.
    return settled(run, id, "not_closed");
  }
  const signature = memberSignature(final, run.member.address);
  signedAs(run, id, signature);
  await execute(jupiter, final, build.context);
  // Jupiter's blockhash, checked against the message, so its height is this transaction's own.
  const landed = await landing(run, signature, build.lastValidBlockHeight);
  if (landed === "landed") return { id };
  return settled(run, id, landed === "unknown" ? "unsure" : "not_closed");
}

async function awaitFill(run: Context, orderPubkey: string): Promise<FillStatus> {
  const until = run.now() + executionConfig.fillTimeoutMs;
  for (;;) {
    const status = await orderStatus(run.deps.jupiter, orderPubkey);
    if (status === "filled" || status === "failed") return status;
    if (run.now() >= until) return "pending";
    await run.sleep(executionConfig.pollMs);
  }
}
