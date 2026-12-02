// Settles what a run left open, on startup and from `npm run reconcile -w server` (design §E3):
//   - a reservation left signing (the process stopped inside a Privy call) or ambiguous (Privy's
//     answer never came), and
//   - a step whose landing nobody proved.
// Proof is the transaction's own signature status on the chain, Jupiter's order status, Privy's
// record of a send under the reservation's reference ID, or, for a share, the split reference's
// own transactions. Sent only on proof it landed; rejected only on proof it never can (its
// blockhash expired with no status, or it landed and failed). Anything else stays as it is.
import type { SplitStorage } from "../split/index.ts";
import type { SentRecord } from "../wallets/privy.ts";
import type { Reservation, WalletStorage } from "../wallets/storage.ts";
import type { Chain } from "./chain.ts";
import { orderStatus } from "./jupiter.ts";
import type { JupiterTrading } from "./jupiter.ts";
import type { ExecutionStep, ExecutionStorage } from "./storage.ts";

export interface ReconcileDeps {
  wallets: WalletStorage;
  execution: ExecutionStorage;
  splits: Pick<SplitStorage, "markPaid">;
  chain: Chain;
  jupiter: JupiterTrading;
  /** Privy's record under a reference ID (wallets/privy.ts findSent). */
  findSent(referenceId: string): Promise<SentRecord | null>;
  now?: () => number;
  logger?: Pick<Console, "info" | "warn">;
}

/** Steps Privy broadcasts (signAndSendTransaction), which can be found by reference ID. */
const privySent = new Set(["gas", "phoenix_open", "share"]);

type Proof = { outcome: "sent"; signature: string } | { outcome: "rejected" } | null;

export async function reconcile(deps: ReconcileDeps): Promise<{ settled: number; proven: number; left: number }> {
  const { wallets, execution, now = Date.now, logger = console } = deps;
  let settled = 0;
  let proven = 0;
  let left = 0;

  for (const reservation of wallets.unresolved()) {
    const step = execution.step(reservation.id);
    let proof: Proof = null;
    try {
      proof = step ? await proveReservation(deps, reservation, step) : null;
    } catch {
      proof = null;
    }
    if (!proof) {
      left++;
      continue;
    }
    const signature = proof.outcome === "sent" ? proof.signature : undefined;
    if (wallets.resolve(reservation.id, proof.outcome, now(), signature)) settled++;
    if (step) {
      execution.updateStep(reservation.id, { signature, landing: proof.outcome === "sent" ? "landed" : "not_landed" }, now());
      if (proof.outcome === "sent") await landed(deps, { ...step, signature: signature! });
    }
  }

  for (const step of execution.unproven()) {
    const reservation = wallets.reservation(step.reservationId);
    // Only steps whose signature went out; the loop above has the rest.
    if (reservation?.state !== "sent" || !step.signature) continue;
    let landing: "landed" | "not_landed" | null = null;
    try {
      landing = await proveLanding(deps, step);
    } catch {
      landing = null;
    }
    if (!landing) {
      left++;
      continue;
    }
    execution.updateStep(step.reservationId, { landing }, now());
    if (landing === "landed") await landed(deps, { ...step, signature: step.signature });
    proven++;
  }
  logger.info("reconciled live steps", { settled, proven, left });
  return { settled, proven, left };
}

async function proveReservation(deps: ReconcileDeps, reservation: Reservation, step: ExecutionStep): Promise<Proof> {
  const { chain } = deps;
  if (step.kind === "phoenix_onboard" || step.kind === "jupiter_order") {
    // signTransaction never broadcasts, and a signing reservation's signed copy reached no one
    // (it would have been settled sent the moment it came back), so it can never land.
    return reservation.state === "signing" ? { outcome: "rejected" } : null;
  }
  if (step.kind === "share" && step.detail.reference) {
    for (const signature of await chain.signaturesFor(step.detail.reference)) {
      if (await chain.signatureStatus(signature) === "landed") return { outcome: "sent", signature };
    }
  }
  if (!privySent.has(step.kind)) return null;
  const record = await deps.findSent(reservation.idempotencyKey);
  if (!record?.hash) return null;
  const status = await chain.signatureStatus(record.hash);
  if (status === "landed") return { outcome: "sent", signature: record.hash };
  // Landed and failed: reverted, and it can't land again.
  if (status === "failed" || record.status === "execution_reverted") return { outcome: "rejected" };
  return null;
}

async function proveLanding(deps: ReconcileDeps, step: ExecutionStep): Promise<"landed" | "not_landed" | null> {
  const { chain } = deps;
  const status = await chain.signatureStatus(step.signature!);
  if (status === "landed") return "landed";
  if (status === "failed") return "not_landed";
  const lastValid = step.detail.lastValidBlockHeight;
  // Only a blockhash this step chose proves expiry; a sponsored send's may have been replaced.
  if (lastValid === undefined || privySent.has(step.kind)) return null;
  if ((await chain.blockHeight()) <= BigInt(lastValid)) return null;
  // Read once more after the height, so a landing in between isn't taken for expiry.
  const last = await chain.signatureStatus(step.signature!);
  return last === "landed" ? "landed" : "not_landed";
}

/** What a proven landing means: a share is paid, a perp is open, an order is open once filled. */
async function landed(deps: ReconcileDeps, step: ExecutionStep & { signature: string }): Promise<void> {
  const { execution, jupiter, now = Date.now } = deps;
  if (step.kind === "share" && step.detail.reference) markPaid(deps, step.detail.reference);
  if (step.kind === "phoenix_open") execution.openPosition(step.reservationId, step.signature, "open", now());
  if (step.kind === "jupiter_order") {
    const fill = step.detail.orderPubkey ? await orderStatus(jupiter, step.detail.orderPubkey).catch(() => "unknown" as const) : "unknown";
    if (fill === "filled" || fill === "failed") execution.updateStep(step.reservationId, { detail: { fill } }, now());
    execution.openPosition(step.reservationId, step.signature, fill === "filled" ? "open" : fill === "failed" ? "not_filled" : "pending_fill", now());
  }
}

function markPaid(deps: ReconcileDeps, reference: string): void {
  try {
    deps.splits.markPaid(reference, (deps.now ?? Date.now)());
  } catch {
    (deps.logger ?? console).warn("a paid share could not be marked paid", { reference });
  }
}
