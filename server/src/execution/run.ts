// The live executor: a member's confirmed call or share payment, carried out with real money from
// their own wallet. Every step runs the same way through the amount guard:
//   reserve (with its step row, in one transaction) → build → sign → land (with its effects, in one
//   transaction)
// and the run stops at the first step that's rejected (nothing moved) or ambiguous (may have).
// Nothing is ever re-signed: a reservation is signed at most once (sign.ts claims it), a run never
// goes back to a step, and a confirmation's run is claimed once (execution_runs): a second call for
// it while it runs gets the same outcome; one after it finished gets the outcome it had; and one after
// a stop resumes it, which settles the steps it left in flight from the chain and reports, but never
// signs or starts a step.
//
// A basket runs in this order: requote, plan, the gas swap if the member's SOL is short, Phoenix
// onboarding if the member has no Phoenix account, each perp leg (atomic: all or nothing), then
// each event leg (a Jupiter keeper fills it after it lands). Each trade is requoted again right
// before it's built, inside its reservation.
//
// Phoenix: one plan per wallet at a time, from reading the children through the open's landing, and
// a child whose open is unresolved, or which this member holds anything else in, is never chosen.
//
// A close (close.ts) is a run of its own close confirmation, claimed the same way, and holds the
// member's wallet through its Phoenix closes; one a stop interrupted settles its close attempts from
// Privy and the chain, never signing again, and reports what they recorded.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { requote, sizeBasket } from "../basket/index.ts";
import type { Basket, Catalog, EventLeg, EventMarket, Leg, PerpLeg } from "../basket/index.ts";
import type { BasketCall, BasketClose, CloseOutcome, Executor, ExecutorOutcome, SharePayment } from "../bot/executor.ts";
import { basketLines, legName, legWhat } from "../bot/voice.ts";
import type { LegResult } from "../bot/voice.ts";
import { PHUSD_MINT, USDC_MINT } from "../wallets/policy.ts";
import { associatedTokenAccount, SignError } from "../wallets/sign.ts";
import type { Signer, SignStep } from "../wallets/sign.ts";
import type { MemberWallet, ReserveResult, WalletStorage } from "../wallets/storage.ts";
import { awaitLanding, compile, computeBudget, toInstruction } from "./chain.ts";
import type { Chain } from "./chain.ts";
import { executionConfig } from "./config.ts";
import { closeLiveBasket, closeReport, resumeClose } from "./close.ts";
import { buildGasSwap, solQuote, unitsFor } from "./gas.ts";
import type { SwapApi } from "./gas.ts";
import { checkOrder, createOrder, execute, heldPositions, memberSignature, orderStatus, withMemberSignature } from "./jupiter.ts";
import type { FillStatus, JupiterTrading } from "./jupiter.ts";
import { checkRegister, childFacts, openInstructions, traderAccounts } from "./phoenix.ts";
import type { PhoenixApi, PhoenixKeys, PhoenixMarket } from "./phoenix.ts";
import { lamportsNeeded, plan } from "./plan.ts";
import type { ChainFacts, ChildFact, Plan, Step } from "./plan.ts";
import { landedEffects, settleSteps, sharePaid } from "./reconcile.ts";
import type { ReconcileDeps, Shares } from "./reconcile.ts";
import { buildShare } from "./share.ts";
import { atomically, ExecutionStorage } from "./storage.ts";
import type { ExecutionStep, StepDetail, StepKind } from "./storage.ts";

/** Fresh prices for a requote: the live catalog (venues/catalog.ts). */
export interface Quotes {
  forTime(now: number): Catalog;
  refreshMarkets(marketIds: readonly string[], candidates?: readonly EventMarket[]): Promise<Map<string, { market: EventMarket; asOf: number }>>;
}

export interface LiveDeps extends Pick<ReconcileDeps, "findSent" | "actionReceipt"> {
  /** The one connection every storage below is built on, so a check and a reserve share a transaction. */
  db: DatabaseSync;
  wallets: WalletStorage;
  execution: ExecutionStorage;
  shares: Shares;
  /** The card's basket, as the chat offered it (BotStorage.basket). */
  basket(offerId: string): Basket | undefined;
  signer: Signer;
  chain: Chain;
  phoenix: PhoenixApi;
  jupiter: JupiterTrading;
  swap: SwapApi;
  quotes: Quotes;
  /** Who runs a confirmation, in execution_runs: this process, unless a test says otherwise. */
  runOwner?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
  logger?: Pick<Console, "info" | "warn">;
}

/** Phoenix's keys and markets, read once per call. */
interface Venue {
  keys?: PhoenixKeys;
  markets?: PhoenixMarket[];
}

/** How one step ended. refused: nothing was reserved or signed. */
type StepEnd = "landed" | "not_landed" | "unsure" | "refused";

class StepFailed extends Error {}

type PlannedRun = Extract<Plan, { kind: "plan" }>;

export class LiveExecutor implements Executor {
  private readonly deps: LiveDeps;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<unknown>;
  private readonly logger: Pick<Console, "info" | "warn">;
  private readonly owner: string;
  /** Runs in flight in this process, by confirmation: a second caller shares the first's outcome. */
  private readonly running = new Map<number, Promise<unknown>>();
  /** The tail of each wallet's queue of Phoenix plans. */
  private readonly wallets = new Map<string, Promise<void>>();

  constructor(deps: LiveDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => delay(ms));
    this.logger = deps.logger ?? console;
    this.owner = deps.runOwner ?? randomUUID();
  }

  // `resumed` needs no branch of its own: every run is looked up by its confirmation first (once),
  // so a run a stop left open is reconciled from its stored steps and never signed again, a finished
  // one reports how it ended, and only a confirmation nothing was ever started under runs fresh.
  // Nothing is reserved or signed before its run is claimed, so that last case moved no money.
  callBasket(call: BasketCall): Promise<ExecutorOutcome> {
    return this.once(call.confirmationId, () => this.basketRun(call), () => this.resumeBasket(call.confirmationId));
  }

  payShare(payment: SharePayment): Promise<ExecutorOutcome> {
    return this.once(payment.confirmationId, () => this.shareRun(payment), () => this.resumeShare(payment.confirmationId));
  }

  closeBasket(close: BasketClose): Promise<CloseOutcome> {
    const { db, wallets, execution, signer, chain, phoenix, jupiter, quotes } = this.deps;
    const deps = {
      db, wallets, execution, signer, chain, phoenix, jupiter, perps: (now: number) => quotes.forTime(now).perps,
      lockWallet: (wallet: string) => this.lockWallet(wallet), now: this.now, sleep: this.sleep, logger: this.logger,
    };
    return this.once<CloseOutcome>(close.confirmationId, () => closeLiveBasket(deps, close).catch((): CloseOutcome => {
      // Each leg settles its own errors, so anything thrown here came before any signing.
      this.logger.warn("live close could not run", { confirmationId: close.confirmationId });
      const report = closeReport(execution, close);
      return report.kind === "done" ? report : { kind: "failed" };
    }), () => resumeClose(this.reconcileDeps(), close, executionConfig.landingTimeoutMs));
  }

  // ---------------------------------------------------------------------------------------------

  /** Runs a confirmation once: claimed in the database, shared in this process, resumed after a stop. */
  private once<T extends { kind: string } = ExecutorOutcome>(confirmationId: number, fresh: () => Promise<T>, resume: () => Promise<T>): Promise<T> {
    const inFlight = this.running.get(confirmationId);
    if (inFlight) return inFlight as Promise<T>;
    const run = (async (): Promise<T> => {
      const claim = this.deps.execution.claimRun(confirmationId, this.owner, this.now());
      if (typeof claim === "object") return (claim.finished as T | null) ?? ({ kind: "ambiguous" } as T);
      // Another runner object in this process holds it; it reports, so this one never runs it.
      if (claim === "running_here") return { kind: "ambiguous" } as T;
      const outcome = claim === "resume" ? await resume() : await fresh();
      this.deps.execution.finishRun(confirmationId, outcome, this.now());
      return outcome;
    })().finally(() => this.running.delete(confirmationId));
    this.running.set(confirmationId, run);
    return run;
  }

  private async basketRun(call: BasketCall): Promise<ExecutorOutcome> {
    const { wallets, execution } = this.deps;
    const member = wallets.member(call.handle);
    const offered = this.deps.basket(call.offerId);
    if (!member || !offered) return { kind: "failed" };
    const release = offered.legs.some((leg) => leg.kind === "perp") ? await this.lockWallet(member.address) : () => {};
    try {
      let requoted: Basket;
      let facts: ChainFacts;
      const venue: Venue = {};
      try {
        const fresh = await this.freshCatalog(offered);
        const decision = fresh && requote(offered, fresh, this.now());
        if (!decision || decision.kind !== "basket") return { kind: "failed" };
        requoted = decision.basket;
        facts = await this.facts(member, call.handle, requoted, venue);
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
      execution.savePlan(call.confirmationId, planned, this.now());

      for (const step of planned.steps) {
        const end = await this.basketStep(call, member, requoted, step, venue);
        // The open has landed or never will: the next plan on this wallet can read the children now.
        if (step.kind === "phoenix_open" && end !== "unsure") release();
        if (end !== "landed") break;
      }
      return this.report(call.confirmationId, planned);
    } finally {
      release();
    }
  }

  /** After a stop: settle what the run left in flight, start nothing, and say how it ended. */
  private async resumeBasket(confirmationId: number): Promise<ExecutorOutcome> {
    await this.settleLeftovers(confirmationId);
    const planned = this.deps.execution.run(confirmationId)?.plan as PlannedRun | null | undefined;
    if (!planned) return { kind: "ambiguous" };
    return this.report(confirmationId, planned);
  }

  private async resumeShare(confirmationId: number): Promise<ExecutorOutcome> {
    await this.settleLeftovers(confirmationId);
    const [step] = this.deps.execution.steps(confirmationId);
    if (!step) return { kind: "failed" };
    return { kind: step.landing === "landed" ? "done" : step.landing === "not_landed" ? "failed" : "ambiguous" };
  }

  /** A reservation still pending was never signed, and won't be now: it goes back. The rest settle from the chain. */
  private async settleLeftovers(confirmationId: number): Promise<void> {
    const { execution, wallets } = this.deps;
    for (const step of execution.steps(confirmationId)) {
      if (wallets.reservation(step.reservationId)?.state === "pending") this.afterError(step.reservationId);
    }
    await settleSteps(this.reconcileDeps(), execution.steps(confirmationId), executionConfig.landingTimeoutMs);
  }

  private reconcileDeps(): ReconcileDeps {
    const { wallets, execution, shares, chain, jupiter, findSent, actionReceipt } = this.deps;
    return { wallets, execution, shares, chain, jupiter, findSent, actionReceipt, now: this.now, logger: this.logger };
  }

  /**
   * What each leg came to, from its stored step, and the gas swap if it landed. Every leg in and filled: what the call
   * bought, at what each landed step put in (its leg requoted right before it was built), never the plan's sizes.
   */
  private report(confirmationId: number, planned: PlannedRun): ExecutorOutcome {
    const steps = this.deps.execution.steps(confirmationId);
    const resultOf = (step: ExecutionStep | undefined): LegResult => {
      if (!step || step.landing === "not_landed") return "not_in";
      if (step.landing !== "landed") return "unsure";
      if (step.kind === "phoenix_open") return "in";
      return step.detail.fill === "filled" ? "in" : step.detail.fill === "failed" ? "unfilled" : "waiting";
    };
    const legs = planned.legs.map((leg: Leg, index: number) => {
      const step = steps.find((s) => s.legIndex === index && (s.kind === "phoenix_open" || s.kind === "jupiter_order"));
      const spent = step?.detail.position && BigInt(step.detail.position.spentMicros);
      return { leg, spent, result: resultOf(step) };
    });
    const held = legs.some((leg) => leg.result === "in" || leg.result === "waiting");
    const unsure = steps.some((s) => s.landing === "unknown" || s.landing === "pending") || legs.some((leg) => leg.result === "unsure");
    // A swap that landed counts even when it left too little SOL to go on: its reservation is exactly what it swapped.
    const gas = steps.find((step) => step.kind === "gas" && step.landing === "landed");
    const gasMicros = gas ? this.deps.wallets.reservation(gas.reservationId)?.amountMicros ?? planned.gasMicros : 0n;
    if (legs.length && !unsure && legs.every(({ result, spent }) => result === "in" && spent !== undefined)) {
      return { kind: "done", bought: { legs: legs.map(({ leg, spent }) => ({ name: legWhat(leg), spentMicros: spent! })), gasMicros } };
    }
    const lines = basketLines(gasMicros, legs.map(({ leg, spent, result }) => ({ name: legName(leg, spent), result })));
    if (held) return { kind: "done", lines };
    if (unsure) return { kind: "ambiguous", lines: lines.length ? lines : undefined };
    return { kind: "failed", lines: lines.length ? lines : undefined };
  }

  private async shareRun(payment: SharePayment): Promise<ExecutorOutcome> {
    const { wallets, execution, shares, chain, signer, db } = this.deps;
    const member = wallets.member(payment.handle);
    const request = shares.request(payment.reference);
    if (!member || !request || !request.inChat || request.member !== payment.handle || request.amount !== payment.amountMicros
      || request.revision !== payment.revision) {
      return { kind: "failed" };
    }
    let destination: string;
    try {
      const usdc = await chain.tokenBalance(await associatedTokenAccount(member.address, USDC_MINT));
      if ((usdc ?? 0n) < payment.amountMicros) return { kind: "insufficient_funds" };
      destination = await associatedTokenAccount(request.recipient, USDC_MINT);
    } catch {
      return { kind: "failed" };
    }
    // The share must still be current when its amount is reserved: one BEGIN IMMEDIATE on the
    // shared connection, so a correction can't land between the check and the reservation.
    const reserved = atomically(db, (): ReserveResult | { ok: false; reason: "stale" } => {
      if (!shares.isCurrentShare(payment.reference, payment.revision)) return { ok: false, reason: "stale" };
      const result = wallets.reserve(payment.confirmationId, payment.amountMicros, this.now());
      if (result.ok) {
        execution.addStep({
          reservationId: result.reservation.id, confirmationId: payment.confirmationId, kind: "share", legIndex: null,
          detail: { reference: payment.reference, destination, amountMicros: String(payment.amountMicros) }, at: this.now(),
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
    const step: SignStep = { kind: "share", destination, reference: payment.reference };
    const sent = await this.signed(id, () => signer.signAndSend(id, built.transaction, { sponsor: true, step }));
    if (sent !== "sent") return { kind: sent === "unsure" ? "ambiguous" : "failed" };
    const landing = await this.land(id, wallets.reservation(id)!.signature!, undefined);
    return { kind: landing === "landed" ? "done" : landing === "unsure" ? "ambiguous" : "failed" };
  }

  // ---------------------------------------------------------------------------------------------

  /** Waits for this wallet's earlier Phoenix plans, then holds the wallet until released (once). */
  private async lockWallet(wallet: string): Promise<() => void> {
    const previous = this.wallets.get(wallet) ?? Promise.resolve();
    let free!: () => void;
    const mine = new Promise<void>((resolve) => (free = resolve));
    const tail = previous.then(() => mine);
    this.wallets.set(wallet, tail);
    await previous;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      free();
      if (this.wallets.get(wallet) === tail) this.wallets.delete(wallet);
    };
  }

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

  /** One leg requoted from fresh prices right before it's built, sized inside what's reserved for it. */
  private async refreshLeg<T extends Leg>(basket: Basket, leg: T, reservedMicros: bigint): Promise<T | null> {
    const alone: Basket = { ...basket, legs: [leg] };
    const fresh = await this.freshCatalog(alone);
    const decision = fresh && requote(alone, fresh, this.now());
    if (!decision || decision.kind !== "basket") return null;
    const sized = sizeBasket(decision.basket, reservedMicros);
    const [repriced] = sized.kind === "sized" ? sized.basket.legs : [];
    if (!repriced || repriced.kind !== leg.kind) return null;
    if (repriced.kind === "perp") {
      return repriced.side === (leg as PerpLeg).side && repriced.collateral <= reservedMicros ? repriced as T : null;
    }
    return repriced.outcome === (leg as EventLeg).outcome && repriced.deposit === reservedMicros ? repriced as T : null;
  }

  private async facts(member: MemberWallet, handle: string, basket: Basket, venue: Venue): Promise<ChainFacts> {
    const { chain, jupiter, phoenix, swap } = this.deps;
    const owner = member.address;
    const perp = basket.legs.find((leg): leg is PerpLeg => leg.kind === "perp");
    const [lamports, usdc, accounts, phusd, positions, markets] = await Promise.all([
      chain.lamports(owner),
      associatedTokenAccount(owner, USDC_MINT).then((account) => chain.tokenBalance(account)),
      perp ? traderAccounts(owner).then((all) => chain.accounts([all.cross, ...all.children])) : Promise.resolve(null),
      perp ? associatedTokenAccount(owner, PHUSD_MINT).then((account) => chain.accounts([account])) : Promise.resolve([null]),
      basket.legs.some((leg) => leg.kind === "event") ? heldPositions(jupiter, owner) : Promise.resolve(new Set<string>()),
      perp ? phoenix.markets() : Promise.resolve([]),
    ]);
    venue.markets = markets;
    const facts: ChainFacts = {
      lamports,
      usdcMicros: usdc ?? 0n,
      phoenixCross: accounts ? accounts[0] !== null : true,
      phusdAccount: phusd[0] !== null,
      children: accounts ? this.usableChildren(handle, perp, childFacts(accounts.slice(1))) : [],
      eventPositions: positions ?? new Set(),
      solQuote: { usdcMicros: 0n, lamports: 0n },
      assetIds: new Map(markets.map((market) => [market.symbol, market.assetId])),
    };
    // Price SOL only when the plan will need to buy some.
    if (facts.lamports < lamportsNeeded(basket, facts)) facts.solQuote = await solQuote(swap, owner);
    return facts;
  }

  /**
   * The chain's children, with those this member's own records rule out marked unusable: an open
   * still unresolved, or a position here in anything but this leg's market and side (which the
   * chain may not show yet).
   */
  private usableChildren(handle: string, perp: PerpLeg | undefined, children: ChildFact[]): ChildFact[] {
    const { execution } = this.deps;
    const blocked = execution.unresolvedChildren(handle);
    for (const held of execution.positions(handle)) {
      if (held.venue !== "phoenix" || held.state !== "open" || held.childIndex === null) continue;
      if (!perp || held.market !== perp.symbol || held.side !== perp.side) blocked.add(held.childIndex);
    }
    return children.map((child) => (blocked.has(child.index) ? { index: child.index, exists: true, isolated: false, positions: [] } : child));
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

  /**
   * Watches a sent step's signature, then records how it landed together with what that means (the
   * position, the share paid). `ownExpiry` only when the signed blockhash is the step's own.
   */
  private async land(reservationId: number, signature: string, ownExpiry: bigint | undefined): Promise<"landed" | "not_landed" | "unsure"> {
    const { db, execution } = this.deps;
    const landing = await awaitLanding(this.deps.chain, signature, {
      lastValidBlockHeight: ownExpiry, timeoutMs: executionConfig.landingTimeoutMs, pollMs: executionConfig.pollMs, now: this.now, sleep: this.sleep,
    });
    let recorded: "landed" | "unknown" | "not_landed" = landing === "landed" ? "landed" : landing === "unknown" ? "unknown" : "not_landed";
    // A share is paid only on its own transaction: the exact transfer, from the member, to the payer, with the reference.
    const step = execution.step(reservationId)!;
    if (recorded === "landed" && step.kind === "share"
      && !await sharePaid(this.deps, this.deps.wallets.reservation(reservationId)!, step, signature).catch(() => false)) {
      recorded = "unknown";
    }
    atomically(db, () => {
      execution.updateStep(reservationId, { signature, landing: recorded }, this.now());
      if (recorded === "landed") landedEffects(this.reconcileDeps(), execution.step(reservationId)!, signature, "pending_fill");
    });
    return recorded === "landed" ? "landed" : recorded === "unknown" ? "unsure" : "not_landed";
  }

  private async basketStep(call: BasketCall, member: MemberWallet, basket: Basket, step: Step, venue: Venue): Promise<StepEnd> {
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
        case "phoenix_open": return await this.open(id, member, basket, step, venue);
        case "jupiter_order": return await this.order(id, call, member, basket, step);
      }
    } catch (error) {
      if (!(error instanceof StepFailed)) this.logger.warn("live step failed", { confirmationId: call.confirmationId, step: step.kind });
      return this.afterError(id);
    }
  }

  private async gas(id: number, member: MemberWallet, step: Extract<Step, { kind: "gas" }>): Promise<StepEnd> {
    const { chain, signer, swap, execution } = this.deps;
    let end: StepEnd;
    if (executionConfig.gasVia === "privy_swap") {
      execution.updateStep(id, { detail: { via: "privy_swap" } }, this.now());
      let actionId = "";
      const sent = await this.signed(id, async () => ({ actionId } = await signer.swapToSol(id, { slippageBps: executionConfig.swapSlippageBps })));
      if (sent !== "sent") return sent;
      execution.updateStep(id, { detail: { actionId } }, this.now());
      end = await this.awaitSwapAction(id);
    } else {
      const built = await buildGasSwap({ api: swap, chain, member: member.address, usdcMicros: step.usdcMicros });
      const sent = await this.signed(id, () => signer.signAndSend(id, built.transaction, { sponsor: true, step: { kind: "gas" } }));
      if (sent !== "sent") return sent;
      end = await this.land(id, this.deps.wallets.reservation(id)!.signature!, undefined);
    }
    if (end !== "landed") return end;
    // Stop unless the swap left enough SOL for what comes next.
    return (await chain.lamports(member.address)) >= step.needLamports ? "landed" : "not_landed";
  }

  /** Settles the Swap action from its receipt and the transaction it names, polling until the landing timeout. */
  private async awaitSwapAction(id: number): Promise<StepEnd> {
    const until = this.now() + executionConfig.landingTimeoutMs;
    for (;;) {
      await settleSteps(this.reconcileDeps(), [this.deps.execution.step(id)!]);
      const landing = this.deps.execution.step(id)!.landing;
      if (landing === "landed" || landing === "not_landed") return landing;
      if (this.now() >= until) {
        this.deps.execution.updateStep(id, { landing: "unknown" }, this.now());
        return "unsure";
      }
      await this.sleep(executionConfig.pollMs);
    }
  }

  private async onboard(id: number, member: MemberWallet): Promise<StepEnd> {
    const { chain, phoenix, signer, execution } = this.deps;
    const built = await phoenix.buildRegister(member.address);
    checkRegister(built.instructions);
    const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
    const transaction = compile({ feePayer: member.address, instructions: built.instructions.map(toInstruction), blockhash, lastValidBlockHeight });
    // Our own blockhash, from the same response as its height: its expiry is proof.
    execution.updateStep(id, { detail: { blockhash, lastValidBlockHeight: String(lastValidBlockHeight) } }, this.now());
    let signedTransaction = "";
    const sent = await this.signed(id, async () => ({ signedTransaction } = await signer.signOnly(id, transaction, { kind: "phoenix_onboard" })));
    if (sent !== "sent") return sent;
    // Phoenix adds its onboarder's signature and broadcasts; the member's signature is the ID.
    const signature = memberSignature(signedTransaction, member.address);
    execution.updateStep(id, { signature }, this.now());
    await phoenix.sendRegister(member.address, signedTransaction);
    return this.land(id, signature, lastValidBlockHeight);
  }

  private async open(id: number, member: MemberWallet, basket: Basket, step: Extract<Step, { kind: "phoenix_open" }>, venue: Venue): Promise<StepEnd> {
    const { chain, phoenix, signer, execution } = this.deps;
    venue.keys ??= await phoenix.keys();
    venue.markets ??= await phoenix.markets();
    const market = venue.markets.find((m) => m.symbol === step.leg.symbol);
    if (!market) throw new StepFailed();
    const leg = await this.refreshLeg(basket, step.leg, step.usdcMicros);
    if (!leg) throw new StepFailed();
    const position = execution.step(id)!.detail.position!;
    execution.updateStep(id, { detail: { position: { ...position, size: String(leg.numBaseLots), spentMicros: String(leg.collateral) } } }, this.now());
    const instructions = await openInstructions({ member: member.address, keys: venue.keys, market, leg, child: step.child });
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
    const sent = await this.signed(id, () => signer.signAndSend(id, withUnits(units), { sponsor: true, step: { kind: "phoenix_open" } }));
    if (sent !== "sent") return sent;
    // Fill or kill: landed means every lot filled, and the position is recorded with the landing.
    return this.land(id, this.deps.wallets.reservation(id)!.signature!, undefined);
  }

  private async order(id: number, call: BasketCall, member: MemberWallet, basket: Basket, step: Extract<Step, { kind: "jupiter_order" }>): Promise<StepEnd> {
    const { jupiter, signer, execution, db } = this.deps;
    const leg = await this.refreshLeg(basket, step.leg, step.usdcMicros);
    const build = leg ? await createOrder(jupiter, member.address, leg) : { refused: "requote" };
    const checked = "refused" in build ? { ok: false as const, reason: build.refused } : await checkOrder(build, leg!, member.address);
    if (!checked.ok || "refused" in build) {
      this.logger.warn("jupiter order refused before signing", { confirmationId: call.confirmationId, reason: checked.ok ? "refused" : checked.reason });
      throw new StepFailed();
    }
    execution.updateStep(id, {
      detail: {
        blockhash: build.blockhash, lastValidBlockHeight: String(build.lastValidBlockHeight),
        orderPubkey: checked.orderPubkey, positionPubkey: checked.positionPubkey,
        position: { ...execution.step(id)!.detail.position!, size: String(leg!.estimatedContractsMicro) },
      },
    }, this.now());
    let signedByPrivy = "";
    const sent = await this.signed(id, async () => ({ signedTransaction: signedByPrivy } = await signer.signOnly(id, build.transaction, { kind: "jupiter_order" })));
    if (sent !== "sent") return sent;
    let final: string;
    try {
      final = withMemberSignature(build.transaction, signedByPrivy, member.address);
    } catch {
      // Privy signed something other than Jupiter's message, which can never land.
      execution.updateStep(id, { landing: "not_landed" }, this.now());
      return "not_landed";
    }
    const signature = memberSignature(final, member.address);
    execution.updateStep(id, { signature }, this.now());
    await execute(jupiter, final, build.context);
    // Jupiter's blockhash, checked against the message, so its height is this transaction's own.
    const landed = await this.land(id, signature, build.lastValidBlockHeight);
    if (landed !== "landed") return landed;
    const fill = await this.awaitFill(checked.orderPubkey);
    atomically(db, () => {
      execution.updateStep(id, { detail: { fill: fill === "unknown" ? "pending" : fill } }, this.now());
      execution.openPosition(id, signature, fill === "filled" ? "open" : fill === "failed" ? "not_filled" : "pending_fill", this.now());
    });
    return "landed";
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

export type { ExecutionStep };
