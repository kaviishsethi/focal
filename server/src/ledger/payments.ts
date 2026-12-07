import {
  address, createSolanaRpc, getCompiledTransactionMessageDecoder, getPublicKeyFromAddress,
  getSignatureFromTransaction, getTransactionDecoder, verifySignature,
} from "@solana/kit";
import { clusterOf, explorerUrl, MEMO_V2_PROGRAM, type Cluster } from "../receipts/memo.ts";
import type { SentRecord } from "../wallets/privy.ts";
import type { Signer } from "../wallets/sign.ts";
import type { MemberWallet, WalletStorage } from "../wallets/storage.ts";
import {
  buildUsdcTransaction, createPaymentRpc, getPaymentMemoPrefix, paymentTokenAccount,
  USDC_MICROS_PER_CENT, verifySignedUsdcTransaction, type PaymentRpc,
} from "./solana.ts";
import type { StoredUsdc, TabStore } from "./storage.ts";
import {
  DEFAULT_MAX_LIVE_TRANSFER_CENTS,
  type CreateSettlementInput,
  type ExecutePaymentResult,
  type PaymentActor,
  type PaymentError,
  type PaymentVerifyResult,
  type ReconciledPayment,
  type TabScope,
  type TabSettlement,
} from "./types.ts";

export interface DelegatedPaymentOptions {
  /** Must share the TabStore's database connection so the reservation and ledger hold commit together. */
  storage: WalletStorage;
  signer: Pick<Signer, "signAndSend">;
  lookupWallet: (scope: TabScope, handle: string) => Promise<MemberWallet | null> | MemberWallet | null;
  balanceMicros?: (walletId: string) => Promise<bigint | null>;
  findSent?: (referenceId: string) => Promise<SentRecord | null>;
}

export interface ExecutePaymentInput {
  scope: TabScope;
  settlementId: string;
  actorHandle: string;
  confirmEventId: string;
  now?: number;
}

export interface PaymentServiceOptions {
  store: TabStore;
  mode: "live" | "demo";
  livePaymentsEnabled: boolean;
  maxLiveTransferCents?: bigint;
  publicUrl?: string;
  rpcUrl?: string | null;
  rpc?: PaymentRpc & {
    getBalance?: (walletAddress: string) => Promise<bigint>;
    getMinimumBalanceForRentExemption?: (space: bigint) => Promise<bigint>;
  };
  cluster?: Cluster;
  lookupWallet?: (scope: TabScope, handle: string) => Promise<PaymentActor | null> | PaymentActor | null;
  delegated?: DelegatedPaymentOptions;
  now?: () => number;
}

const error = (code: string, message: string): PaymentError => ({ ok: false, code, message });
const disabled = () => error("live_payments_disabled", "on-chain payments are disabled on this server.");
const notFound = () => error("not_found", "that USDC payment isn't here.");
const sameWallet = (a: PaymentActor, b: PaymentActor) => a.privyUserId === b.privyUserId && a.address === b.address;
const signerReady = (wallet: MemberWallet) => !wallet.paused && wallet.signer === "active";
type ExecuteFailureCode = Extract<ExecutePaymentResult, { ok: false }>["code"];
const paymentFailure = (code: ExecuteFailureCode, message: string) => ({ ok: false as const, code, message });
const cannotRelay = () => paymentFailure("relay_failed", "couldn't submit the USDC payment.");
const noWallet = (role: "payer" | "payee") => paymentFailure(`no_${role}_wallet`, `the ${role} needs a verified focal wallet.`);
const signerPaused = () => paymentFailure("signer_paused", "your focal wallet's signer is paused or inactive.");
const payeePaused = () => paymentFailure("payee_paused", "the recipient's focal wallet signer is paused or inactive.");
const tokenAccountBytes = 165n;
const standardTokenAccountRent = 2_039_280n;

function livePaymentRpc(rpcUrl: string): NonNullable<PaymentServiceOptions["rpc"]> {
  const solana = createSolanaRpc(rpcUrl);
  const timeout = () => ({ abortSignal: AbortSignal.timeout(15_000) });
  const commitment = { commitment: "confirmed" } as const;
  return {
    ...createPaymentRpc(rpcUrl),
    async getBalance(owner) {
      return (await solana.getBalance(address(owner), commitment).send(timeout())).value;
    },
    getMinimumBalanceForRentExemption(space) {
      return solana.getMinimumBalanceForRentExemption(space, commitment).send(timeout());
    },
  };
}

function expectedPayment(record: StoredUsdc) {
  const { settlement: s, cluster, needsRecipientAta } = record;
  if (!s.payerAddress || !s.payeeAddress || !cluster || !s.commitment || !s.messageHash || s.lastValidBlockHeight === null) return null;
  return {
    id: s.id, cluster, payerAddress: s.payerAddress, payeeAddress: s.payeeAddress, amountCents: s.amountCents,
    commitment: s.commitment, messageHash: s.messageHash, lastValidBlockHeight: s.lastValidBlockHeight, needsRecipientAta,
  };
}

/** Verify the exact transfer and memo when Privy supplies a distinct fee payer. */
async function verifySponsoredUsdc(wire: string, expected: NonNullable<ReturnType<typeof expectedPayment>>) {
  const bytes = Buffer.from(wire, "base64");
  const decoder = getTransactionDecoder();
  const messageDecoder = getCompiledTransactionMessageDecoder();
  const tx = decoder.decode(bytes);
  const message = messageDecoder.decode(tx.messageBytes);
  const payer = address(expected.payerAddress);
  if ((message.version !== "legacy" && message.version !== 0)
    || (message.version === 0 && message.addressTableLookups?.length)
    || message.header.numSignerAccounts !== 2 || message.header.numReadonlySignerAccounts > 1
    || message.staticAccounts[0] === payer || message.staticAccounts[1] !== payer) return null;

  const rebuilt = await buildUsdcTransaction(expected, {
    blockhash: message.lifetimeToken, lastValidBlockHeight: BigInt(expected.lastValidBlockHeight),
  }, false);
  if (rebuilt.commitment !== expected.commitment) return null;
  const canonical = messageDecoder.decode(decoder.decode(Buffer.from(rebuilt.unsignedTxBase64, "base64")).messageBytes);
  if (canonical.version !== "legacy" || canonical.instructions.length !== message.instructions.length) return null;
  for (const [i, instruction] of canonical.instructions.entries()) {
    const actual = message.instructions[i]!;
    const accounts = instruction.accountIndices ?? [];
    const actualAccounts = actual.accountIndices ?? [];
    const program = canonical.staticAccounts[instruction.programAddressIndex];
    const dataMatches = program === MEMO_V2_PROGRAM
      ? getPaymentMemoPrefix(actual.data, expected.commitment) !== undefined
      : Buffer.from(instruction.data ?? []).equals(Buffer.from(actual.data ?? []));
    if (program !== message.staticAccounts[actual.programAddressIndex]
      || accounts.length !== actualAccounts.length
      || accounts.some((index, j) => canonical.staticAccounts[index] !== message.staticAccounts[actualAccounts[j]!])
      || !dataMatches) return null;
  }
  const payerSignature = tx.signatures[payer];
  if (!payerSignature || !await verifySignature(await getPublicKeyFromAddress(payer), payerSignature, tx.messageBytes)) return null;
  return { signature: getSignatureFromTransaction(tx) };
}

/** Check history again after establishing that the transaction can no longer land. */
async function unlandedPayment(
  rpc: PaymentRpc, signature: string, canNoLongerLand: () => Promise<boolean>,
): Promise<"failed" | "expired" | "pending" | "relayable"> {
  const previous = await rpc.signatureStatus(signature);
  if (previous.kind === "seen") return previous.commitment === "finalized" && previous.failed ? "failed" : "pending";
  if (!await canNoLongerLand()) return "relayable";
  const later = await rpc.signatureStatus(signature);
  if (later.kind === "none") return "expired";
  return later.commitment === "finalized" && later.failed ? "failed" : "pending";
}

export function createPaymentService(options: PaymentServiceOptions) {
  const {
    store, mode, livePaymentsEnabled, maxLiveTransferCents: requestedCap = DEFAULT_MAX_LIVE_TRANSFER_CENTS,
    publicUrl, rpcUrl, rpc = rpcUrl ? livePaymentRpc(rpcUrl) : undefined,
    cluster = rpcUrl ? clusterOf(rpcUrl) : "mainnet-beta", lookupWallet, delegated, now = Date.now,
  } = options;
  const maxLiveTransferCents = requestedCap < DEFAULT_MAX_LIVE_TRANSFER_CENTS ? requestedCap : DEFAULT_MAX_LIVE_TRANSFER_CENTS;
  const canSend = mode === "live" && livePaymentsEnabled;
  const canCreateLivePay = canSend && Boolean(delegated && rpc) && cluster === "mainnet-beta";
  const reconciling = new Map<string, Promise<PaymentVerifyResult>>();
  const sending = new Set<number>();
  const notices = new Map<string, ReconciledPayment>();
  const queueNotice = (payment: ReconciledPayment) => notices.set(payment.settlement.id, payment);

  async function walletStatusFor(scope: TabScope, handle: string): Promise<"active" | "paused" | "missing"> {
    try {
      if (!delegated) return await lookupWallet?.(scope, handle) ? "active" : "missing";
      const wallet = await delegated.lookupWallet(scope, handle);
      if (!wallet) return "missing";
      return signerReady(wallet) ? "active" : "paused";
    } catch {
      return "missing";
    }
  }

  async function hasWalletFor(scope: TabScope, handle: string): Promise<boolean> {
    return await walletStatusFor(scope, handle) === "active";
  }

  /** Receipt URL, independent of payment execution readiness. */
  function payUrlFor(id = ""): string | null {
    if (!publicUrl) return null;
    try {
      const url = new URL(`${publicUrl.replace(/\/+$/, "")}/pay/${encodeURIComponent(id)}`);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch {
      return null;
    }
  }

  function createSettlement(input: CreateSettlementInput): ReturnType<TabStore["createSettlement"]> {
    if (input.rail === "usdc" && input.amountCents > maxLiveTransferCents) {
      return { ...error("payment_limit", "that payment exceeds the USDC limit."), reason: "payment_limit" };
    }
    if (input.rail === "usdc" && delegated && !canCreateLivePay) {
      return { ...disabled(), reason: "live_payments_disabled" };
    }
    if (input.rail === "usdc" && !delegated && canSend && (!payUrlFor() || !rpc || !lookupWallet)) {
      return { ...error("payment_link_unavailable", "a USDC payment link isn't available here."), reason: "payment_link_unavailable" };
    }
    return store.createSettlement(input);
  }

  function proof(settlement: TabSettlement, chainProof: Extract<PaymentVerifyResult, { ok: true }>["chainProof"], onCluster?: Cluster): PaymentVerifyResult {
    const provenance = settlement.status !== "settled" ? "pending_confirmation"
      : settlement.rail === "external" ? "external_confirmed"
      : settlement.rail === "demo" ? "demo_simulated" : "solana_usdc";
    return {
      ok: true, settlement, chainProof, provenance,
      explorerUrl: settlement.signature && chainProof === "verified" ? explorerUrl(settlement.signature, onCluster) : null,
    };
  }

  async function recoverDelegatedSignature(record: StoredUsdc): Promise<StoredUsdc> {
    const { reservationId, settlement } = record;
    if (!delegated || reservationId === null || settlement.signature || settlement.status !== "submitted") return record;
    const reservation = delegated.storage.reservation(reservationId);
    if (!reservation) return record;
    if (reservation.state === "rejected") {
      return store.finishUsdc(settlement.id, "submitted", settlement.messageHash, "failed", now()) ?? record;
    }
    const recoverable = reservation.state === "signing" || reservation.state === "ambiguous";
    const lookup = recoverable ? delegated.findSent : undefined;
    const sent = await lookup?.(reservation.idempotencyKey);
    const signature = reservation.signature ?? sent?.hash;
    if (signature) return store.saveDelegatedSignature(settlement.id, reservationId, signature) ?? record;
    if (sending.has(reservationId) || (reservation.state !== "pending" && !lookup)
      || settlement.lastValidBlockHeight === null || !rpc || record.cluster !== cluster
      || await rpc.blockHeight("finalized") <= BigInt(settlement.lastValidBlockHeight)) return record;

    // Check Privy's reference again after the finalized height crosses the expiry boundary.
    const later = await lookup?.(reservation.idempotencyKey);
    if (later?.hash) return store.saveDelegatedSignature(settlement.id, reservationId, later.hash) ?? record;
    const at = now();
    return store.finishUsdc(settlement.id, "submitted", settlement.messageHash, "expired", at, (current) => {
      if (current.settlement.signature || sending.has(reservationId)) return false;
      return reservation.state === "pending"
        ? delegated.storage.cancelPendingPayment(reservationId, at)
        : delegated.storage.resolve(reservationId, "rejected", at);
    }) ?? store.loadUsdc(settlement.id) ?? record;
  }

  async function checkUsdc(id: string, relay: boolean, onSettled?: (payment: ReconciledPayment) => void): Promise<PaymentVerifyResult> {
    let record = store.loadUsdc(id);
    if (!record) return notFound();
    try {
      record = await recoverDelegatedSignature(record);
    } catch {
      return proof(store.getSettlement(id) ?? record.settlement, "unavailable");
    }
    const { settlement, wireTxBase64, reservationId } = record;
    const { status, messageHash, signature } = settlement;

    if (status === "requested" && now() > settlement.expiresAt) {
      const result = store.finishUsdc(id, "requested", null, "expired", now());
      return result ? proof(result.settlement, "not_applicable") : checkUsdc(id, false, onSettled);
    }
    if (status === "requested" || status === "failed" || status === "expired") return proof(settlement, "not_applicable");
    if (!rpc || mode !== "live" || record.cluster !== cluster) return proof(settlement, "unavailable");
    const expected = expectedPayment(record);
    if (!expected) return proof(settlement, "unavailable");

    try {
      if (status === "prepared") {
        if (await rpc.blockHeight("finalized") > BigInt(expected.lastValidBlockHeight)) {
          const result = store.finishUsdc(id, "prepared", messageHash, "expired", now());
          return result ? proof(result.settlement, "not_applicable") : checkUsdc(id, false, onSettled);
        }
        return proof(settlement, "pending");
      }
      if (!signature) return proof(settlement, reservationId === null ? "unavailable" : "pending");

      const found = await rpc.getFinalizedTransaction(signature);
      if (found) {
        const valid = await verifySignedUsdcTransaction(found.wireTxBase64, expected)
          ?? (record.sponsored ? await verifySponsoredUsdc(found.wireTxBase64, expected) : null);
        if (valid?.signature !== signature || found.meta === null || found.meta.err === undefined) return proof(settlement, "unavailable");
        if (status === "settled") return proof(settlement, found.meta.err === null ? "verified" : "unavailable", cluster);
        const next = found.meta.err === null ? "settled" : "failed";
        const at = now();
        const result = store.finishUsdc(id, "submitted", messageHash, next, at, () => {
          if (reservationId !== null) delegated?.storage.resolve(reservationId, "sent", at, signature);
          return true;
        });
        if (!result) return checkUsdc(id, false, onSettled);
        if (next === "settled") onSettled?.({ settlement: result.settlement, explorerUrl: explorerUrl(signature, cluster) });
        return proof(result.settlement, next === "settled" ? "verified" : "not_applicable", cluster);
      }
      if (status === "settled") return proof(settlement, "unavailable");

      const landing = await unlandedPayment(rpc, signature, async () => {
        if (await rpc.blockHeight("finalized") <= BigInt(expected.lastValidBlockHeight)) return false;
        if (!record.sponsored) return true;
        // Privy can replace the sponsored blockhash. Use the provider's expiry for that signature.
        if (reservationId === null || !delegated?.findSent) return false;
        const reservation = delegated.storage.reservation(reservationId);
        const sent = reservation && await delegated.findSent(reservation.idempotencyKey);
        return sent?.hash === signature && sent.status === "failed";
      });
      if (landing === "failed" || landing === "expired") {
        const at = now();
        const result = store.finishUsdc(id, "submitted", messageHash, landing, at, () => {
          if (reservationId !== null) delegated?.storage.resolve(reservationId, "rejected", at);
          return true;
        });
        return result ? proof(result.settlement, "not_applicable") : checkUsdc(id, false, onSettled);
      }
      if (landing === "relayable" && relay && canSend && wireTxBase64) {
        const verified = await verifySignedUsdcTransaction(wireTxBase64, expected);
        if (verified?.signature !== signature) return proof(settlement, "unavailable");
        const current = store.getSettlement(id);
        if (current?.status !== "submitted") return checkUsdc(id, false, onSettled);
        const balanceError = store.usdcBalanceError(current, now());
        if (balanceError) return balanceError;
        // The signature and wire are already durable. Replaying these same bytes can't debit twice.
        if (await rpc.sendTransaction(wireTxBase64) !== signature) return proof(settlement, "unavailable");
        return checkUsdc(id, false, onSettled);
      }
      return proof(settlement, "pending");
    } catch {
      return proof(store.getSettlement(id) ?? settlement, "unavailable");
    }
  }

  function reconcile(id: string, relay: boolean, onSettled?: (payment: ReconciledPayment) => void): Promise<PaymentVerifyResult> {
    const existing = reconciling.get(id);
    if (existing) {
      // A concurrent public verification may have captured a pre-submission row.
      return relay ? existing.then(async () => {
        const record = store.loadUsdc(id);
        return record?.settlement.status === "submitted" ? reconcile(id, true, onSettled) : checkUsdc(id, false, onSettled);
      }) : existing.then((result) => result.ok ? result : checkUsdc(id, false));
    }
    const run = checkUsdc(id, relay, onSettled).finally(() => reconciling.delete(id));
    reconciling.set(id, run);
    return run;
  }

  async function verifyPayment(id: string): Promise<PaymentVerifyResult> {
    const settlement = store.getSettlement(id);
    if (!settlement) return error("not_found", "that payment isn't here.");
    return settlement.rail === "usdc" ? reconcile(id, false, canSend ? queueNotice : undefined) : proof(settlement, "not_applicable");
  }

  async function reconcilePendingUsdc(): Promise<ReconciledPayment[]> {
    for (const id of store.usdcInFlight(now())) await reconcile(id, true, queueNotice);
    const settled = [...notices.values()];
    notices.clear();
    return settled;
  }

  function settleDemo(input: { scope: TabScope; settlementId: string; actorHandle: string; confirmEventId: string; now: number }) {
    if (mode !== "demo") return { ...error("demo_only", "this payment requires demo mode."), reason: "demo_only" };
    return store.confirmDemoSettlement(input.scope, input.actorHandle, input);
  }

  function paymentResult(settlement: TabSettlement, at: number, alreadySettled = false): ExecutePaymentResult {
    const { payerHandle, payeeHandle, signature } = settlement;
    return {
      ok: true, settlement, signature,
      explorerUrl: signature ? explorerUrl(signature, store.loadUsdc(settlement.id)?.cluster ?? cluster) : null,
      remainingCents: store.getPairBalance(settlement, payerHandle, payeeHandle, at)?.amountCents ?? 0n,
      ...(alreadySettled ? { alreadySettled } : {}),
    };
  }

  async function executePayment(input: ExecutePaymentInput): Promise<ExecutePaymentResult> {
    const { scope, settlementId, actorHandle, confirmEventId } = input;
    const time = () => input.now ?? now();
    const settlement = store.getSettlement(settlementId);
    if (!settlement || settlement.app !== scope.app || settlement.groupId !== scope.groupId) {
      return paymentFailure("not_found", "that payment isn't here.");
    }
    if (settlement.payerHandle !== actorHandle) return paymentFailure("not_payer", "only the payer can confirm this payment.");
    if (settlement.status === "settled") return paymentResult(settlement, time(), true);
    if (settlement.status === "submitted" && settlement.confirmEventId === confirmEventId) {
      await reconcile(settlementId, false, queueNotice);
      const current = store.getSettlement(settlementId);
      return current?.status === "settled" || current?.status === "submitted"
        ? paymentResult(current, time(), current.status === "settled") : cannotRelay();
    }
    if (settlement.status === "expired" || (settlement.status === "requested" && time() > settlement.expiresAt)) {
      if (settlement.rail === "usdc") store.finishUsdc(settlementId, "requested", null, "expired", time());
      return paymentFailure("expired", "that payment request expired.");
    }
    if (settlement.status !== "requested" || !confirmEventId) return paymentFailure("not_pending", "that payment is closed.");
    if (mode === "demo") {
      const result = settleDemo({ ...input, now: time() });
      if (result.ok) return paymentResult(result.settlement, time(), result.duplicate);
      if (result.code === "overpayment") return paymentFailure("balance_changed", result.message);
      return paymentFailure(result.code === "expired" || result.code === "not_found" ? result.code : "not_pending", result.message);
    }
    if (settlement.rail !== "usdc") return paymentFailure("not_pending", "that payment can't be confirmed here.");
    if (!canCreateLivePay || !rpc || !delegated) return paymentFailure("live_payments_disabled", disabled().message);
    if (settlement.amountCents > maxLiveTransferCents) return paymentFailure("over_cap", "that payment exceeds the USDC limit.");
    if (store.usdcBalanceError(settlement, time())) {
      store.finishUsdc(settlementId, "requested", null, "expired", time());
      return paymentFailure("balance_changed", "the payable balance changed. request a fresh payment.");
    }

    try {
      const [payer, payee] = await Promise.all([
        delegated.lookupWallet(scope, actorHandle), delegated.lookupWallet(scope, settlement.payeeHandle),
      ]);
      if (!payer) return noWallet("payer");
      if (!payee || payer.address === payee.address || payer.privyUserId === payee.privyUserId) {
        return noWallet("payee");
      }
      if (!signerReady(payer)) return signerPaused();
      if (!signerReady(payee)) return payeePaused();
      const amountMicros = settlement.amountCents * USDC_MICROS_PER_CENT;
      if (delegated.balanceMicros) {
        const balance = await delegated.balanceMicros(payer.walletId);
        if (balance === null) return cannotRelay();
        if (balance < amountMicros) return paymentFailure("insufficient_balance", "your focal wallet needs more USDC.");
      }
      const destination = await paymentTokenAccount(payee.address, cluster);
      const [hasAta, lifetime] = await Promise.all([rpc.accountExists(destination), rpc.latestBlockhash()]);
      const lastValidBlockHeight = Number(lifetime.lastValidBlockHeight);
      if (!Number.isSafeInteger(lastValidBlockHeight) || lastValidBlockHeight < 0) return cannotRelay();
      const needsRecipientAta = !hasAta;
      const built = await buildUsdcTransaction({
        id: settlementId, cluster, payerAddress: payer.address, payeeAddress: payee.address, amountCents: settlement.amountCents,
      }, lifetime, needsRecipientAta);
      const sponsor = !needsRecipientAta;
      if (!sponsor && rpc.getBalance) {
        const [balance, fee, rent] = await Promise.all([
          rpc.getBalance(payer.address), rpc.feeForMessage(built.messageBase64),
          rpc.getMinimumBalanceForRentExemption?.(tokenAccountBytes) ?? standardTokenAccountRent,
        ]);
        if (fee === null || !Number.isSafeInteger(fee) || fee < 0) return cannotRelay();
        if (balance < BigInt(fee) + rent) {
          return paymentFailure("insufficient_sol", "your focal wallet needs more SOL to create the recipient's USDC account and pay the network fee.");
        }
      }
      const at = time();
      const held = store.beginDelegatedUsdc(settlementId, confirmEventId, {
        ...built, payer, payee, cluster, lastValidBlockHeight, needsRecipientAta, sponsored: sponsor,
      }, at, () => {
        const current = (wallet: MemberWallet) => {
          const stored = delegated.storage.member(wallet.handle);
          return stored && sameWallet(wallet, stored) && wallet.walletId === stored.walletId ? stored : null;
        };
        const payerNow = current(payer);
        const payeeNow = current(payee);
        const deny = (failure: ReturnType<typeof paymentFailure>) => ({ ...failure, reason: failure.code });
        if (!payerNow) return deny(noWallet("payer"));
        if (!payeeNow) return deny(noWallet("payee"));
        if (!signerReady(payerNow)) return deny(signerPaused());
        if (!signerReady(payeeNow)) return deny(payeePaused());
        const confirmed = delegated.storage.recordConfirmation({
          handle: payer.handle, kind: "payment", recipientAddress: payee.address, ref: settlementId, amountMicros,
          eventId: confirmEventId, at,
        });
        const reservation = delegated.storage.reserve(confirmed.id, amountMicros, at);
        return reservation.ok ? { ok: true, reservationId: reservation.reservation.id } : deny(cannotRelay());
      });
      if (!held.ok) {
        if (held.code === "not_pending") {
          const current = store.getSettlement(settlementId);
          if (current?.status === "settled" || (current?.status === "submitted" && current.confirmEventId === confirmEventId)) {
            return paymentResult(current, time(), current.status === "settled");
          }
        }
        switch (held.code) {
          case "not_found": case "not_pending": case "expired": case "balance_changed":
          case "no_payer_wallet": case "no_payee_wallet": case "signer_paused": case "payee_paused":
            return paymentFailure(held.code, held.message);
          default:
            return cannotRelay();
        }
      }
      const { reservationId } = held;
      sending.add(reservationId);
      try {
        const sent = await delegated.signer.signAndSend(reservationId, built.unsignedTxBase64, {
          sponsor, step: { kind: "payment", walletId: payer.walletId, commitment: built.commitment },
        });
        if (!sent.signature) return cannotRelay();
        store.saveDelegatedSignature(settlementId, reservationId, sent.signature);
      } catch {
        const reservation = delegated.storage.reservation(reservationId);
        if (reservation?.state === "rejected") {
          store.finishUsdc(settlementId, "submitted", built.messageHash, "failed", time());
          const member = delegated.storage.member(payer.handle);
          if (member && !signerReady(member)) return signerPaused();
          return cannotRelay();
        }
        if (!reservation || reservation.state === "pending") return cannotRelay();
      } finally {
        sending.delete(reservationId);
      }
      let settledHere = false;
      await reconcile(settlementId, false, () => { settledHere = true; });
      const current = store.getSettlement(settlementId);
      return current?.status === "settled" || current?.status === "submitted"
        ? paymentResult(current, time(), current.status === "settled" && !settledHere) : cannotRelay();
    } catch {
      return cannotRelay();
    }
  }

  return {
    mode, livePaymentsEnabled, canCreateLivePay, maxLiveTransferCents, payUrlFor, walletStatusFor, hasWalletFor, createSettlement, executePayment,
    verifyPayment, reconcilePendingUsdc, settleDemo,
  };
}

export type PaymentService = ReturnType<typeof createPaymentService>;
