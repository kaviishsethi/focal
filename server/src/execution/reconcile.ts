// Settles what a run left open: on startup and from `npm run reconcile -w server` (every open
// reservation and unproven step), and when a stopped run resumes (its own steps, design §E3).
//
// Landed, on proof: the signature (the step's, or failing that its reservation's) at confirmed or
// finalized with no error; for a share, also the transaction itself: one USDC TransferChecked from
// the member's own account, by the member, to the expected destination, for exactly the share, with
// the reference. A gas swap through Privy's Swap action is proven by its action receipt and the
// transaction it names, never by the member's SOL going up.
// Can't land, on finalized proof only: the signature failed at finalized, or the step's own
// blockhash (stored before signing, for the steps whose blockhash nobody can replace) is past its
// last valid height at finalized with no status for it. An RPC error or a "processed" status proves
// nothing. Only "can't land" gives a reservation's amount back. Anything else stays as it is.
//
// A step's landing and what it means (the position, the share paid) are written together.
//
// Close attempts (close.ts) settle the same way and are never signed again: a Phoenix close from
// Privy's record of its send or its signature's status (Privy broadcast it, so only a finalized
// failure proves it can't land); a Jupiter sale or claim from its signature, with its own
// blockhash's expiry as proof against. A landed close records its execution_closes row in the same
// transaction, a sale only once Jupiter reports its order filled.
import type { Reservation, WalletStorage } from "../wallets/storage.ts";
import type { SentRecord } from "../wallets/privy.ts";
import { TOKEN_PROGRAM, USDC_MINT } from "../wallets/policy.ts";
import { associatedTokenAccount } from "../wallets/sign.ts";
import { awaitLanding, isLanded, provenNotLanded } from "./chain.ts";
import type { Chain } from "./chain.ts";
import { executionConfig } from "./config.ts";
import { orderStatus } from "./jupiter.ts";
import type { FillStatus, JupiterTrading } from "./jupiter.ts";
import { atomically } from "./storage.ts";
import type { CloseAttempt, ExecutionStep, ExecutionStorage } from "./storage.ts";

/** The bill storage as execution uses it, behind one interface (live.ts billShares). */
export interface Shares {
  /**
   * The share as the bill storage holds it, or undefined. `member`: the member who owes it (their
   * phone handle, which keys their wallet), resolved from the chat identity the share is for, or
   * undefined while that identity isn't bound. `ambiguous`: the chat recorded its payment as unknown.
   */
  request(reference: string): {
    member: string | undefined; recipient: string; amount: bigint; revision: number; inChat: boolean; ambiguous: boolean;
  } | undefined;
  /** Whether `revision` is still the share's current one. */
  isCurrentShare(reference: string, revision: number): boolean;
  /** Records the share paid. Runs inside the caller's transaction when there is one. */
  markPaid(reference: string, at: number): void;
  /** Records a claimed payment proven not to have moved anything (BillStorage.settlePayment "failed"). */
  settlePayment(reference: string, confirmationId: number, outcome: "failed", at: number): void;
}

export interface ReconcileDeps {
  wallets: WalletStorage;
  execution: ExecutionStorage;
  shares: Pick<Shares, "markPaid" | "settlePayment">;
  chain: Chain;
  jupiter: JupiterTrading;
  /** Privy's record of a send under a reference ID (wallets/privy.ts findSent). */
  findSent(referenceId: string): Promise<SentRecord | null>;
  /** Privy's receipt for a wallet action (wallets/privy.ts actionReceipt). */
  actionReceipt(walletId: string, actionId: string): Promise<{ status: string; signatures: string[] }>;
  now?: () => number;
  logger?: Pick<Console, "info" | "warn">;
}

/** Steps Privy broadcasts (signAndSendTransaction), whose blockhash Privy may replace. */
const sponsored = new Set(["gas", "phoenix_open", "share"]);
/** Steps signed with signTransaction, which broadcast nothing themselves. */
const signedOnly = new Set(["phoenix_onboard", "jupiter_order"]);

type Proof = { landed: true; signature: string } | { landed: false } | null;

export type Totals = { settled: number; proven: number; left: number };

/** Every open reservation and unproven step, then any landed step missing its position. */
export async function reconcile(deps: ReconcileDeps): Promise<Totals> {
  const { wallets, execution, logger = console } = deps;
  const steps = new Map<number, ExecutionStep>();
  for (const reservation of wallets.unresolved()) {
    const step = execution.step(reservation.id);
    if (step) steps.set(step.reservationId, step);
  }
  for (const step of execution.unproven()) steps.set(step.reservationId, step);
  const totals = await settleSteps(deps, [...steps.values()].sort((a, b) => a.reservationId - b.reservationId));
  for (const step of execution.landedWithoutPosition()) await effects(deps, step, step.signature!);
  const attempts = new Map<number, CloseAttempt>();
  for (const reservation of wallets.unresolved()) {
    const found = execution.closeAttempt(reservation.id);
    if (found) attempts.set(found.reservationId, found);
  }
  for (const found of execution.unprovenCloseAttempts()) attempts.set(found.reservationId, found);
  const closes = await settleCloseAttempts(deps, [...attempts.values()].sort((a, b) => a.reservationId - b.reservationId));
  const all = { settled: totals.settled + closes.settled, proven: totals.proven + closes.proven, left: totals.left + closes.left };
  logger.info("reconciled live steps", all);
  return all;
}

/**
 * Settles these close attempts once each, never signing; with `watchMs`, a sent one still unproven
 * is watched that long. A reservation still pending (reserved, never claimed) is left to the run
 * that holds it; one the guard refused moved nothing.
 */
export async function settleCloseAttempts(deps: ReconcileDeps, attempts: readonly CloseAttempt[], watchMs = 0): Promise<Totals> {
  const { wallets, execution, now = Date.now } = deps;
  const totals: Totals = { settled: 0, proven: 0, left: 0 };
  for (const found of attempts) {
    const reservation = wallets.reservation(found.reservationId);
    if (!reservation || reservation.state === "pending") continue;
    if (reservation.state === "rejected") {
      if (found.landing === "pending" || found.landing === "unknown") execution.updateCloseAttempt(found.reservationId, { landing: "not_landed" }, now());
      continue;
    }
    const open = reservation.state === "signing" || reservation.state === "ambiguous";
    let proof: Proof = null;
    if (found.landing === "landed") {
      proof = found.signature ? { landed: true, signature: found.signature } : null;
    } else {
      try {
        proof = open ? await proveCloseReservation(deps, reservation, found) : await proveCloseLanding(deps, reservation, found, watchMs);
      } catch {
        proof = null;
      }
    }
    if (!proof) {
      totals.left++;
      continue;
    }
    const landed = proof.landed;
    const signature = proof.landed ? proof.signature : undefined;
    // A sale lands before a keeper fills it: only a fill is a close.
    const fill: FillStatus | undefined = landed && found.detail.step === "jupiter_sell"
      ? found.detail.orderPubkey ? await orderStatus(deps.jupiter, found.detail.orderPubkey).catch(() => "unknown" as const) : "unknown"
      : undefined;
    const closed = landed && (fill === undefined || fill === "filled");
    atomically(execution.db, () => {
      if (open) wallets.resolve(reservation.id, landed ? "sent" : "rejected", now(), signature);
      execution.updateCloseAttempt(found.reservationId, {
        signature, landing: landed ? "landed" : "not_landed", ...fill === "filled" || fill === "failed" ? { detail: { fill } } : {},
      }, now());
      if (closed) execution.closeFromAttempt(found.reservationId, now());
    });
    if (landed && !closed && fill !== "failed") totals.left++;
    else if (open) totals.settled++;
    else totals.proven++;
  }
  return totals;
}

/** A close's own blockhash expiry: a Jupiter sale's or claim's, which nobody else could have replaced. */
function closeExpiry(found: CloseAttempt): bigint | undefined {
  const { step, blockhash, lastValidBlockHeight } = found.detail;
  return step !== "phoenix_close" && blockhash && lastValidBlockHeight !== undefined ? BigInt(lastValidBlockHeight) : undefined;
}

/** A close reservation left signing or ambiguous. */
async function proveCloseReservation(deps: ReconcileDeps, reservation: Reservation, found: CloseAttempt): Promise<Proof> {
  const { chain } = deps;
  if (found.detail.step !== "phoenix_close") {
    // signTransaction broadcasts nothing, and Bluff submits it itself; a copy signed while this
    // process stopped reached no one, and can never land once its blockhash is past its height.
    const expiry = closeExpiry(found);
    if (reservation.state !== "signing" || expiry === undefined) return null;
    return (await chain.blockHeight("finalized")) > expiry ? { landed: false } : null;
  }
  const record = await deps.findSent(reservation.idempotencyKey);
  if (!record?.hash) return null;
  if (isLanded(await chain.signatureStatus(record.hash))) return { landed: true, signature: record.hash };
  return (await provenNotLanded(chain, record.hash, undefined)) ? { landed: false } : null;
}

/** A sent close nobody proved yet: its own signature, or its reservation's when the attempt never got one. */
async function proveCloseLanding(deps: ReconcileDeps, reservation: Reservation, found: CloseAttempt, watchMs: number): Promise<Proof> {
  const { chain, now = Date.now } = deps;
  const signature = found.signature ?? reservation.signature;
  if (!signature) return null;
  const expiry = closeExpiry(found);
  if (isLanded(await chain.signatureStatus(signature))) return { landed: true, signature };
  if (watchMs > 0) {
    const watched = await awaitLanding(chain, signature, { lastValidBlockHeight: expiry, timeoutMs: watchMs, pollMs: executionConfig.pollMs, now });
    if (watched === "landed") return { landed: true, signature };
    if (watched === "failed" || watched === "expired") return { landed: false };
  }
  return (await provenNotLanded(chain, signature, expiry)) ? { landed: false } : null;
}

/**
 * Settles these steps once each; with `watchMs`, a sent step still unproven is watched that long.
 * A reservation still pending (reserved, never claimed) is left to the run that holds it.
 */
export async function settleSteps(deps: ReconcileDeps, steps: readonly ExecutionStep[], watchMs = 0): Promise<Totals> {
  const totals: Totals = { settled: 0, proven: 0, left: 0 };
  for (const step of steps) {
    const reservation = deps.wallets.reservation(step.reservationId);
    if (!reservation) continue;
    const open = reservation.state === "signing" || reservation.state === "ambiguous";
    const unproven = reservation.state === "sent" && (step.landing === "pending" || step.landing === "unknown");
    if (!open && !unproven) continue;
    let proof: Proof = null;
    try {
      proof = open ? await proveReservation(deps, reservation, step) : await proveLanding(deps, reservation, step, watchMs);
    } catch {
      proof = null;
    }
    if (!proof) {
      totals.left++;
      continue;
    }
    await record(deps, step, reservation, proof, open);
    if (open) totals.settled++;
    else totals.proven++;
  }
  return totals;
}

/** Writes a proof: the reservation (when it was left open), the step and its effects, in one transaction. */
async function record(deps: ReconcileDeps, step: ExecutionStep, reservation: Reservation, proof: NonNullable<Proof>, open: boolean): Promise<void> {
  const { wallets, execution, now = Date.now } = deps;
  const signature = proof.landed ? proof.signature : undefined;
  atomically(execution.db, () => {
    if (open) wallets.resolve(reservation.id, proof.landed ? "sent" : "rejected", now(), signature);
    execution.updateStep(step.reservationId, { signature, landing: proof.landed ? "landed" : "not_landed" }, now());
    if (signature) landedEffects(deps, step, signature, "pending_fill");
    else notLandedEffects(deps, step);
  });
  if (signature && step.kind === "jupiter_order") await effects(deps, step, signature);
}

/** What a landing means, written inside the caller's transaction. */
export function landedEffects(deps: Pick<ReconcileDeps, "execution" | "shares" | "now" | "logger">, step: ExecutionStep, signature: string, fill: "open" | "pending_fill" | "not_filled"): void {
  const { execution, now = Date.now } = deps;
  if (step.kind === "phoenix_open") execution.openPosition(step.reservationId, signature, "open", now());
  if (step.kind === "jupiter_order") execution.openPosition(step.reservationId, signature, fill, now());
  if (step.kind === "share" && step.detail.reference) {
    try {
      deps.shares.markPaid(step.detail.reference, now());
    } catch {
      // The money moved, but the share is no longer current; logged for a person to look at.
      (deps.logger ?? console).warn("a paid share could not be marked paid", { reference: step.detail.reference });
    }
  }
}

/**
 * What a share's proven non-landing means, inside the caller's transaction: nothing moved, so its
 * claimed payment is settled as failed and the member can confirm it again. That holds whether the
 * chat recorded the payment as unknown or a stop kept it from recording anything; settlePayment
 * changes nothing unless the share is still unpaid under this step's confirmation.
 */
function notLandedEffects(deps: Pick<ReconcileDeps, "shares" | "now" | "logger">, step: ExecutionStep): void {
  const { reference } = step.detail;
  if (step.kind !== "share" || !reference) return;
  try {
    deps.shares.settlePayment(reference, step.confirmationId, "failed", (deps.now ?? Date.now)());
  } catch {
    (deps.logger ?? console).warn("an unsent share could not be reopened", { reference });
  }
}

/** A landed order's fill, from Jupiter's status for the verified order account, with its position. */
async function effects(deps: ReconcileDeps, step: ExecutionStep, signature: string): Promise<void> {
  const { execution, jupiter, now = Date.now } = deps;
  if (step.kind === "phoenix_open") {
    atomically(execution.db, () => landedEffects(deps, step, signature, "open"));
    return;
  }
  if (step.kind !== "jupiter_order") return;
  const fill: FillStatus = step.detail.orderPubkey ? await orderStatus(jupiter, step.detail.orderPubkey).catch(() => "unknown" as const) : "unknown";
  atomically(execution.db, () => {
    if (fill === "filled" || fill === "failed") execution.updateStep(step.reservationId, { detail: { fill } }, now());
    execution.openPosition(step.reservationId, signature, fill === "filled" ? "open" : fill === "failed" ? "not_filled" : "pending_fill", now());
  });
}

/** The height a step's own blockhash is valid to, when nobody else could have replaced it. */
function ownExpiry(step: ExecutionStep): bigint | undefined {
  const { blockhash, lastValidBlockHeight } = step.detail;
  return blockhash && lastValidBlockHeight !== undefined && !sponsored.has(step.kind) ? BigInt(lastValidBlockHeight) : undefined;
}

/** A reservation left signing or ambiguous. */
async function proveReservation(deps: ReconcileDeps, reservation: Reservation, step: ExecutionStep): Promise<Proof> {
  const { chain } = deps;
  if (signedOnly.has(step.kind)) {
    // signTransaction broadcasts nothing, and a copy signed while this process stopped reached no
    // one; once its blockhash is past its height at finalized, nobody can ever land it.
    const expiry = ownExpiry(step);
    if (reservation.state !== "signing" || expiry === undefined) return null;
    return (await chain.blockHeight("finalized")) > expiry ? { landed: false } : null;
  }
  if (step.kind === "gas" && step.detail.via === "privy_swap") return proveSwapAction(deps, reservation, step);
  if (step.kind === "share") {
    for (const signature of await chain.signaturesFor(step.detail.reference ?? "")) {
      if (isLanded(await chain.signatureStatus(signature)) && await sharePaid(deps, reservation, step, signature)) return { landed: true, signature };
    }
  }
  const record = await deps.findSent(reservation.idempotencyKey);
  if (!record?.hash) return null;
  if (isLanded(await chain.signatureStatus(record.hash))) {
    if (step.kind === "share" && !await sharePaid(deps, reservation, step, record.hash)) return null;
    return { landed: true, signature: record.hash };
  }
  // Privy's blockhash isn't ours to read expiry from: only a finalized failure proves it can't land.
  return (await provenNotLanded(chain, record.hash, undefined)) ? { landed: false } : null;
}

/** A sent step nobody proved yet: its own signature, or its reservation's when the step never got one. */
async function proveLanding(deps: ReconcileDeps, reservation: Reservation, step: ExecutionStep, watchMs: number): Promise<Proof> {
  const { chain, now = Date.now } = deps;
  if (step.kind === "gas" && step.detail.via === "privy_swap") return proveSwapAction(deps, reservation, step);
  const signature = step.signature ?? reservation.signature;
  if (!signature) return null;
  const expiry = ownExpiry(step);
  let landed = isLanded(await chain.signatureStatus(signature));
  if (!landed && watchMs > 0) {
    const watched = await awaitLanding(chain, signature, { lastValidBlockHeight: expiry, timeoutMs: watchMs, pollMs: executionConfig.pollMs, now });
    if (watched === "failed" || watched === "expired") return { landed: false };
    landed = watched === "landed";
  }
  if (landed) {
    if (step.kind === "share" && !await sharePaid(deps, reservation, step, signature)) return null;
    return { landed: true, signature };
  }
  return (await provenNotLanded(chain, signature, expiry)) ? { landed: false } : null;
}

/** The Swap action's receipt and the transaction it names; never the member's SOL balance. */
async function proveSwapAction(deps: ReconcileDeps, reservation: Reservation, step: ExecutionStep): Promise<Proof> {
  const { wallets, chain } = deps;
  const walletId = wallets.spending(reservation.id)?.member?.walletId;
  if (!step.detail.actionId || !walletId) return null;
  const receipt = await deps.actionReceipt(walletId, step.detail.actionId);
  for (const signature of receipt.signatures) {
    if (isLanded(await chain.signatureStatus(signature))) return receipt.status === "succeeded" ? { landed: true, signature } : null;
  }
  if (receipt.status !== "failed" || !receipt.signatures.length) return null;
  for (const signature of receipt.signatures) if ((await provenNotLanded(chain, signature, undefined)) !== "failed") return null;
  return { landed: false };
}

/**
 * Whether `signature` is this share's payment: landed without error, with exactly one SPL Token
 * instruction, a USDC TransferChecked from the member's own USDC account, by the member, to the
 * expected destination, for exactly the share, carrying the reference.
 */
export async function sharePaid(deps: Pick<ReconcileDeps, "wallets" | "chain">, reservation: Reservation, step: ExecutionStep, signature: string): Promise<boolean> {
  const { reference, destination, amountMicros } = step.detail;
  const member = deps.wallets.spending(reservation.id)?.member?.address;
  if (!reference || !destination || amountMicros === undefined || !member) return false;
  const transaction = await deps.chain.transaction(signature, "confirmed");
  if (!transaction || transaction.failed) return false;
  const token = transaction.instructions.filter((ix) => ix.program === TOKEN_PROGRAM);
  if (token.length !== 1) return false;
  const [{ accounts, data }] = token as [typeof token[number]];
  if (data.length !== 10 || data[0] !== 12 || data[9] !== 6) return false;
  const amount = new DataView(data.buffer, data.byteOffset + 1, 8).getBigUint64(0, true);
  const source = await associatedTokenAccount(member, USDC_MINT);
  return amount === BigInt(amountMicros) && reservation.amountMicros === amount && accounts.length === 5 && accounts[0] === source
    && accounts[1] === USDC_MINT && accounts[2] === destination && accounts[3] === member && accounts[4] === reference;
}
