// The live executor: a member's confirmed call or share payment, carried out with real money from
// their own wallet. Every step runs the same way through the amount guard:
//   reserve (with its step row, in one transaction) → build → sign → land → record
// and the run stops at the first step that's rejected (nothing moved) or ambiguous (may have).
// Nothing is ever re-signed: a reservation is signed at most once (sign.ts claims it), a run never
// goes back to a step, and a confirmation that already has steps is reported, never run again.
//
// A basket runs in this order: requote, plan, the gas swap if the member's SOL is short, Phoenix
// onboarding if the member has no Phoenix account, each perp leg (atomic: all or nothing), then
// each event leg (a Jupiter keeper fills it after it lands).
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { requote } from "../basket/index.ts";
import type { Basket, Catalog, EventLeg, EventMarket } from "../basket/index.ts";
import type { BasketCall, Executor, ExecutorOutcome, SharePayment } from "../bot/executor.ts";
import { basketLines, legName } from "../bot/voice.ts";
import type { LegResult } from "../bot/voice.ts";
import type { SplitStorage } from "../split/index.ts";
import { PHUSD_MINT, USDC_MINT } from "../wallets/policy.ts";
import { associatedTokenAccount, SignError } from "../wallets/sign.ts";
import type { Signer } from "../wallets/sign.ts";
import type { MemberWallet, ReserveResult, WalletStorage } from "../wallets/storage.ts";
import { awaitLanding, compile, computeBudget, toInstruction } from "./chain.ts";
import type { Chain, Landing } from "./chain.ts";
import { executionConfig } from "./config.ts";
import { buildGasSwap, solQuote, unitsFor } from "./gas.ts";
import type { SwapApi } from "./gas.ts";
import { checkOrder, createOrder, execute, heldPositions, memberSignature, orderStatus, withMemberSignature } from "./jupiter.ts";
import type { FillStatus, JupiterTrading } from "./jupiter.ts";
import { checkRegister, childFacts, openInstructions, traderAccounts } from "./phoenix.ts";
import type { PhoenixApi, PhoenixKeys, PhoenixMarket } from "./phoenix.ts";
import { lamportsNeeded, plan } from "./plan.ts";
import type { ChainFacts, Step } from "./plan.ts";
import { buildShare } from "./share.ts";
import { atomically, ExecutionStorage } from "./storage.ts";
import type { StepDetail, StepKind } from "./storage.ts";

/** Fresh prices for a requote: the live catalog (venues/catalog.ts). */
export interface Quotes {
  forTime(now: number): Catalog;
  refreshMarkets(marketIds: readonly string[], candidates?: readonly EventMarket[]): Promise<Map<string, { market: EventMarket; asOf: number }>>;
}

export interface LiveDeps {
  /** The one connection every storage below is built on, so a check and a reserve share a transaction. */
  db: DatabaseSync;
  wallets: WalletStorage;
  execution: ExecutionStorage;
  splits: Pick<SplitStorage, "isCurrentShare" | "markPaid" | "request">;
  /** The card's basket, as the chat offered it (BotStorage.basket). */
  basket(offerId: string): Basket | undefined;
  signer: Signer;
  chain: Chain;
  phoenix: PhoenixApi;
  jupiter: JupiterTrading;
  swap: SwapApi;
  quotes: Quotes;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
  logger?: Pick<Console, "warn">;
}

/** Phoenix's keys and markets, read once per call. */
interface Venue {
  keys?: PhoenixKeys;
  markets?: PhoenixMarket[];
}

/** How one step ended. refused: nothing was reserved or signed. */
type StepEnd = "landed" | "not_landed" | "unsure" | "refused";

class StepFailed extends Error {}

export class LiveExecutor implements Executor {
  private readonly deps: LiveDeps;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<unknown>;
  private readonly logger: Pick<Console, "warn">;

  constructor(deps: LiveDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => delay(ms));
    this.logger = deps.logger ?? console;
  }

  async callBasket(call: BasketCall): Promise<ExecutorOutcome> {
    const { wallets, execution } = this.deps;
    // A confirmation runs once. Seen again (a redelivered event), it's reported, never re-run.
    if (execution.steps(call.confirmationId).length) return { kind: "ambiguous" };
    const member = wallets.member(call.handle);
    const offered = this.deps.basket(call.offerId);
    if (!member || !offered) return { kind: "failed" };

    let requoted: Basket;
    let facts: ChainFacts;
    const venue: Venue = {};
    try {
      const fresh = await this.freshCatalog(offered);
      const decision = fresh && requote(offered, fresh, this.now());
      if (!decision || decision.kind !== "basket") return { kind: "failed" };
      requoted = decision.basket;
      facts = await this.facts(member, requoted, venue);
    } catch {
      this.logger.warn("live call could not read the venues or the chain", { confirmationId: call.confirmationId });
      return { kind: "failed" };
    }
    const planned = plan(requoted, call.amountMicros, facts);
    if (planned.kind === "insufficient_funds") return { kind: "insufficient_funds" };
    if (planned.kind === "too_small") {
      return planned.minimumMicros === null ? { kind: "failed" } : { kind: "below_minimum", minimumMicros: planned.minimumMicros };
    }
    if (planned.kind !== "plan") return { kind: "failed" };

    const results = new Map<number, LegResult>();
    let stopped: "not_landed" | "unsure" | undefined;
    for (const step of planned.steps) {
      const end = await this.basketStep(call, member, step, venue, results);
      if (end !== "landed") {
        stopped = end === "unsure" ? "unsure" : "not_landed";
        if ("legIndex" in step) results.set(step.legIndex, end === "unsure" ? "unsure" : "not_in");
        break;
      }
    }
    const legs = planned.legs.map((leg, index) => ({ name: legName(leg), result: results.get(index) ?? "not_in" as LegResult }));
    const held = legs.some((leg) => leg.result === "in" || leg.result === "waiting");
    const unsure = stopped === "unsure" || legs.some((leg) => leg.result === "unsure");
    // A swap that landed counts even when it left too little SOL to go on.
    const gasLanded = execution.steps(call.confirmationId).some((step) => step.kind === "gas" && step.landing === "landed");
    const lines = basketLines(gasLanded ? planned.gasMicros : 0n, legs);
    if (held) return { kind: "done", lines };
    if (unsure) return { kind: "ambiguous", lines: lines.length ? lines : undefined };
    return { kind: "failed", lines: lines.length ? lines : undefined };
  }

  async payShare(payment: SharePayment): Promise<ExecutorOutcome> {
    const { wallets, execution, splits, chain, signer, db } = this.deps;
    if (execution.steps(payment.confirmationId).length) return { kind: "ambiguous" };
    const member = wallets.member(payment.handle);
    const request = splits.request(payment.reference);
    if (!member || !request || !request.inChat || request.memberId !== payment.handle || request.amount !== payment.amountMicros
      || request.revision !== payment.revision) {
      return { kind: "failed" };
    }
    try {
      const usdc = await chain.tokenBalance(await associatedTokenAccount(member.address, USDC_MINT));
      if ((usdc ?? 0n) < payment.amountMicros) return { kind: "insufficient_funds" };
    } catch {
      return { kind: "failed" };
    }
    // The share must still be current when its amount is reserved: one BEGIN IMMEDIATE on the
    // shared connection, so a correction can't land between the check and the reservation.
    const reserved = atomically(db, (): ReserveResult | { ok: false; reason: "stale" } => {
      if (!splits.isCurrentShare(payment.reference, payment.revision)) return { ok: false, reason: "stale" };
      const result = wallets.reserve(payment.confirmationId, payment.amountMicros, this.now());
      if (result.ok) {
        execution.addStep({
          reservationId: result.reservation.id, confirmationId: payment.confirmationId, kind: "share", legIndex: null,
          detail: { reference: payment.reference }, at: this.now(),
        });
      }
      return result;
    });
    if (!reserved.ok) return { kind: "failed" };
    const id = reserved.reservation.id;
    let built: Awaited<ReturnType<typeof buildShare>>;
    try {
      built = await buildShare({ chain, member: member.address, recipient: request.recipient, amountMicros: payment.amountMicros, reference: payment.reference });
    } catch {
      this.afterError(id);
      return { kind: "failed" };
    }
    const sent = await this.signed(id, () => signer.signAndSend(id, built.transaction, { sponsor: true, usdcDestination: built.destination }));
    if (sent !== "sent") return { kind: sent === "unsure" ? "ambiguous" : "failed" };
    const signature = wallets.reservation(id)!.signature!;
    const landing = await this.land(id, signature, undefined);
    if (landing === "landed") {
      this.markPaid(payment.reference);
      return { kind: "done" };
    }
    return { kind: landing === "unsure" ? "ambiguous" : "failed" };
  }

  // ---------------------------------------------------------------------------------------------

  private async freshCatalog(basket: Basket): Promise<Catalog | null> {
    const { quotes } = this.deps;
    const cached = quotes.forTime(this.now());
    const ids = basket.legs.flatMap((leg) => (leg.kind === "event" ? [leg.marketId] : []));
    if (!ids.length) return cached;
    const fresh = await quotes.refreshMarkets(ids, cached.events);
    if (ids.some((id) => !fresh.has(id))) return null;
    const asOf = Math.min(cached.asOf, ...[...fresh.values()].map((quote) => quote.asOf));
    return { ...cached, asOf, events: cached.events.map((market) => fresh.get(market.marketId)?.market ?? market) };
  }

  private async facts(member: MemberWallet, basket: Basket, venue: Venue): Promise<ChainFacts> {
    const { chain, jupiter, phoenix, swap } = this.deps;
    const owner = member.address;
    const hasPerp = basket.legs.some((leg) => leg.kind === "perp");
    const [lamports, usdc, accounts, phusd, positions, markets] = await Promise.all([
      chain.lamports(owner),
      associatedTokenAccount(owner, USDC_MINT).then((account) => chain.tokenBalance(account)),
      hasPerp ? traderAccounts(owner).then((all) => chain.accounts([all.cross, ...all.children])) : Promise.resolve(null),
      hasPerp ? associatedTokenAccount(owner, PHUSD_MINT).then((account) => chain.accounts([account])) : Promise.resolve([null]),
      basket.legs.some((leg) => leg.kind === "event") ? heldPositions(jupiter, owner) : Promise.resolve(new Set<string>()),
      hasPerp ? phoenix.markets() : Promise.resolve([]),
    ]);
    venue.markets = markets;
    const facts: ChainFacts = {
      lamports,
      usdcMicros: usdc ?? 0n,
      phoenixCross: accounts ? accounts[0] !== null : true,
      phusdAccount: phusd[0] !== null,
      children: accounts ? childFacts(accounts.slice(1)) : [],
      eventPositions: positions ?? new Set(),
      solQuote: { usdcMicros: 0n, lamports: 0n },
      assetIds: new Map(markets.map((market) => [market.symbol, market.assetId])),
    };
    // Price SOL only when the plan will need to buy some.
    if (facts.lamports < lamportsNeeded(basket, facts)) facts.solQuote = await solQuote(swap, owner);
    return facts;
  }

  /** Reserves a step's amount and records the step, in one transaction. */
  private reserve(confirmationId: number, kind: StepKind, amountMicros: bigint, legIndex: number | null, detail: StepDetail = {}) {
    const { db, wallets, execution } = this.deps;
    return atomically(db, () => {
      const result = wallets.reserve(confirmationId, amountMicros, this.now());
      if (result.ok) {
        execution.addStep({ reservationId: result.reservation.id, confirmationId, kind, legIndex, detail, at: this.now() });
      }
      return result;
    });
  }

  /** Gives back a reservation that was never signed (its build failed). */
  private abandon(reservationId: number): void {
    const { wallets } = this.deps;
    if (wallets.claim(reservationId)) wallets.settle(reservationId, "rejected", this.now());
  }

  /**
   * After a step threw: a reservation never claimed goes back; one that was rejected moved
   * nothing; anything else may have been signed, so it stays for reconciling.
   */
  private afterError(reservationId: number): "not_landed" | "unsure" {
    const state = this.deps.wallets.reservation(reservationId)?.state;
    if (state === "pending") this.abandon(reservationId);
    if (state === "pending" || state === "rejected") {
      this.deps.execution.updateStep(reservationId, { landing: "not_landed" }, this.now());
      return "not_landed";
    }
    this.deps.execution.updateStep(reservationId, { landing: "unknown" }, this.now());
    return "unsure";
  }

  /** Runs one signing call: "sent", or how it failed. A sign failure has already settled the reservation. */
  private async signed(reservationId: number, sign: () => Promise<unknown>): Promise<"sent" | "not_landed" | "unsure"> {
    try {
      await sign();
      return "sent";
    } catch (error) {
      if (!(error instanceof SignError)) return this.afterError(reservationId);
      const ambiguous = error.code === "ambiguous";
      this.deps.execution.updateStep(reservationId, { landing: ambiguous ? "unknown" : "not_landed" }, this.now());
      return ambiguous ? "unsure" : "not_landed";
    }
  }

  /** Watches a sent step's signature and records how it landed. */
  private async land(reservationId: number, signature: string, lastValidBlockHeight: bigint | undefined): Promise<"landed" | "not_landed" | "unsure"> {
    const landing: Landing = await awaitLanding(this.deps.chain, signature, {
      lastValidBlockHeight, timeoutMs: executionConfig.landingTimeoutMs, pollMs: executionConfig.pollMs, now: this.now, sleep: this.sleep,
    });
    const recorded = landing === "landed" ? "landed" : landing === "unknown" ? "unknown" : "not_landed";
    this.deps.execution.updateStep(reservationId, { signature, landing: recorded }, this.now());
    return landing === "landed" ? "landed" : landing === "unknown" ? "unsure" : "not_landed";
  }

  private markPaid(reference: string): void {
    try {
      this.deps.splits.markPaid(reference, this.now());
    } catch {
      // The money moved; a correction since then makes the split say so itself.
      this.logger.warn("a paid share could not be marked paid", { reference });
    }
  }

  private async basketStep(
    call: BasketCall, member: MemberWallet, step: Step, venue: Venue, results: Map<number, LegResult>,
  ): Promise<StepEnd> {
    const legIndex = "legIndex" in step ? step.legIndex : null;
    const position: StepDetail["position"] = step.kind === "phoenix_open"
      ? { handle: call.handle, venue: "phoenix", market: step.leg.symbol, side: step.leg.side, childIndex: step.child.index,
        size: String(step.leg.numBaseLots), spentMicros: String(step.leg.collateral) }
      : step.kind === "jupiter_order"
        ? { handle: call.handle, venue: "jupiter", market: step.leg.marketId, side: step.leg.outcome, childIndex: null,
          size: String(step.leg.estimatedContractsMicro), spentMicros: String(step.leg.deposit) }
        : undefined;
    const reserved = this.reserve(call.confirmationId, step.kind, step.usdcMicros, legIndex, position ? { position } : {});
    if (!reserved.ok) {
      this.logger.warn("live step not reserved", { confirmationId: call.confirmationId, step: step.kind, reason: reserved.reason });
      return "refused";
    }
    const id = reserved.reservation.id;
    try {
      switch (step.kind) {
        case "gas": return await this.gas(id, member, step);
        case "phoenix_onboard": return await this.onboard(id, member);
        case "phoenix_open": {
          const end = await this.open(id, call, member, step, venue);
          if (end === "landed") results.set(step.legIndex, "in");
          return end;
        }
        case "jupiter_order": {
          const end = await this.order(id, call, member, step.leg);
          if (end.result) results.set(step.legIndex, end.result);
          return end.end;
        }
      }
    } catch (error) {
      if (!(error instanceof StepFailed)) this.logger.warn("live step failed", { confirmationId: call.confirmationId, step: step.kind });
      return this.afterError(id);
    }
  }

  private async gas(id: number, member: MemberWallet, step: Extract<Step, { kind: "gas" }>): Promise<StepEnd> {
    const { chain, signer, swap } = this.deps;
    if (executionConfig.gasVia === "privy_swap") {
      let actionId = "";
      const sent = await this.signed(id, async () => ({ actionId } = await signer.swapToSol(id, { slippageBps: executionConfig.swapSlippageBps })));
      if (sent !== "sent") return sent;
      this.deps.execution.updateStep(id, { detail: { actionId } }, this.now());
      const enough = await this.waitForLamports(member.address, step.needLamports);
      this.deps.execution.updateStep(id, { landing: enough ? "landed" : "unknown" }, this.now());
      return enough ? "landed" : "unsure";
    }
    const built = await buildGasSwap({ api: swap, chain, member: member.address, usdcMicros: step.usdcMicros });
    this.deps.execution.updateStep(id, { detail: { lastValidBlockHeight: String(built.lastValidBlockHeight) } }, this.now());
    const sent = await this.signed(id, () => signer.signAndSend(id, built.transaction, { sponsor: true }));
    if (sent !== "sent") return sent;
    const landed = await this.land(id, this.deps.wallets.reservation(id)!.signature!, undefined);
    if (landed !== "landed") return landed;
    // Stop unless the swap left enough SOL for what comes next.
    return (await chain.lamports(member.address)) >= step.needLamports ? "landed" : "not_landed";
  }

  private async waitForLamports(owner: string, need: bigint): Promise<boolean> {
    const until = this.now() + executionConfig.landingTimeoutMs;
    for (;;) {
      if ((await this.deps.chain.lamports(owner).catch(() => 0n)) >= need) return true;
      if (this.now() >= until) return false;
      await this.sleep(executionConfig.pollMs);
    }
  }

  private async onboard(id: number, member: MemberWallet): Promise<StepEnd> {
    const { chain, phoenix, signer } = this.deps;
    const built = await phoenix.buildRegister(member.address);
    checkRegister(built.instructions);
    const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
    const transaction = compile({ feePayer: member.address, instructions: built.instructions.map(toInstruction), blockhash, lastValidBlockHeight });
    this.deps.execution.updateStep(id, { detail: { lastValidBlockHeight: String(lastValidBlockHeight) } }, this.now());
    let signedTransaction = "";
    const sent = await this.signed(id, async () => ({ signedTransaction } = await signer.signOnly(id, transaction)));
    if (sent !== "sent") return sent;
    // Phoenix adds its onboarder's signature and broadcasts; the member's signature is the ID.
    const signature = memberSignature(signedTransaction, member.address);
    this.deps.execution.updateStep(id, { signature }, this.now());
    await phoenix.sendRegister(member.address, signedTransaction);
    return this.land(id, signature, lastValidBlockHeight);
  }

  private async open(
    id: number, call: BasketCall, member: MemberWallet, step: Extract<Step, { kind: "phoenix_open" }>, venue: Venue,
  ): Promise<StepEnd> {
    const { chain, phoenix, signer, execution } = this.deps;
    venue.keys ??= await phoenix.keys();
    venue.markets ??= await phoenix.markets();
    const market = venue.markets.find((m) => m.symbol === step.leg.symbol);
    if (!market) throw new StepFailed();
    const instructions = await openInstructions({ member: member.address, keys: venue.keys, market, leg: step.leg, child: step.child });
    const table = executionConfig.phoenix.lookupTable;
    const lookupTables = { [table]: await chain.lookupTable(table) };
    const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
    const keepStatic = [USDC_MINT, PHUSD_MINT];
    const withUnits = (units: number) => compile({
      feePayer: member.address, blockhash, lastValidBlockHeight, lookupTables, keepStatic,
      instructions: [...computeBudget(units, executionConfig.phoenix.computeUnitPriceMicroLamports), ...instructions],
    });
    const units = await unitsFor(chain, withUnits(executionConfig.maxComputeUnits), executionConfig.phoenix.fallbackComputeUnits);
    // An unfillable book fails Privy's simulation: rejected, and nothing moves.
    const sent = await this.signed(id, () => signer.signAndSend(id, withUnits(units), { sponsor: true }));
    if (sent !== "sent") return sent;
    const signature = this.deps.wallets.reservation(id)!.signature!;
    const landed = await this.land(id, signature, undefined);
    // Fill or kill: landed means every lot filled.
    if (landed === "landed") execution.openPosition(id, signature, "open", this.now());
    return landed;
  }

  private async order(id: number, call: BasketCall, member: MemberWallet, leg: EventLeg): Promise<{ end: StepEnd; result?: LegResult }> {
    const { jupiter, signer, execution } = this.deps;
    const build = await createOrder(jupiter, member.address, leg);
    if ("refused" in build || checkOrder(build, leg, member.address) !== null) {
      this.logger.warn("jupiter order refused before signing", {
        confirmationId: call.confirmationId, reason: "refused" in build ? build.refused : checkOrder(build, leg, member.address),
      });
      throw new StepFailed();
    }
    execution.updateStep(id, {
      detail: { lastValidBlockHeight: String(build.lastValidBlockHeight), orderPubkey: build.orderPubkey, positionPubkey: build.positionPubkey },
    }, this.now());
    let signedByPrivy = "";
    const sent = await this.signed(id, async () => ({ signedTransaction: signedByPrivy } = await signer.signOnly(id, build.transaction)));
    if (sent !== "sent") return { end: sent };
    let final: string;
    try {
      final = withMemberSignature(build.transaction, signedByPrivy, member.address);
    } catch {
      // Privy signed something other than Jupiter's message, which can never land.
      execution.updateStep(id, { landing: "not_landed" }, this.now());
      return { end: "not_landed" };
    }
    const signature = memberSignature(final, member.address);
    execution.updateStep(id, { signature }, this.now());
    await execute(jupiter, final, build.context);
    const landed = await this.land(id, signature, build.lastValidBlockHeight);
    if (landed !== "landed") return { end: landed };
    const fill = await this.awaitFill(build.orderPubkey);
    const state = fill === "filled" ? "open" : fill === "failed" ? "not_filled" : "pending_fill";
    execution.updateStep(id, { detail: { fill: fill === "unknown" ? "pending" : fill } }, this.now());
    execution.openPosition(id, signature, state, this.now());
    return { end: "landed", result: fill === "filled" ? "in" : fill === "failed" ? "unfilled" : "waiting" };
  }

  private async awaitFill(orderPubkey: string): Promise<FillStatus> {
    const until = this.now() + executionConfig.fillTimeoutMs;
    for (;;) {
      const status = await orderStatus(this.deps.jupiter, orderPubkey);
      if (status === "filled" || status === "failed") return status;
      if (this.now() >= until) return "pending";
      await this.sleep(executionConfig.pollMs);
    }
  }
}
