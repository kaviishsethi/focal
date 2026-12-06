export type TabApp = "imessage" | "telegram" | "demo";

export interface TabScope {
  app: TabApp;
  groupId: string;
}

export type ExpenseStatus = "pending" | "open" | "disputed" | "void";
export type SettlementRail = "usdc" | "external" | "demo";
export type SettlementPurpose = "tab" | "send";
export type SettlementStatus = "requested" | "prepared" | "submitted" | "settled" | "expired" | "failed";

export interface TabShare {
  expenseId: string;
  memberHandle: string;
  shareCents: bigint;
}

export interface TabExpense extends TabScope {
  id: string;
  eventId: string;
  replyMessageId: string | null;
  payerHandle: string;
  label: string;
  totalCents: bigint;
  status: ExpenseStatus;
  createdAt: number;
  shares: TabShare[];
}

export interface TabSettlement extends TabScope {
  id: string;
  requestEventId: string;
  replyMessageId: string | null;
  confirmEventId: string | null;
  payerHandle: string;
  payeeHandle: string;
  amountCents: bigint;
  rail: SettlementRail;
  purpose: SettlementPurpose;
  status: SettlementStatus;
  note: string | null;
  createdAt: number;
  expiresAt: number;
  settledAt: number | null;
  payerPrivyId: string | null;
  payeePrivyId: string | null;
  payerAddress: string | null;
  payeeAddress: string | null;
  commitment: string | null;
  messageHash: string | null;
  lastValidBlockHeight: number | null;
  signature: string | null;
}

export interface PairBalance {
  fromHandle: string;
  toHandle: string;
  amountCents: bigint;
  oldestOpenAt: number;
  pendingCents: bigint;
}

export interface TabSnapshot {
  expenses: TabExpense[];
  balances: PairBalance[];
  settlements: TabSettlement[];
}

export type SplitSpec =
  | { kind: "equal"; totalCents: bigint; participantHandles: string[] }
  | { kind: "custom"; totalCents: bigint; amounts: Array<{ handle: string; cents: bigint }>; payerIncluded: boolean }
  | { kind: "weights"; totalCents: bigint; weights: Array<{ handle: string; weight: number }> }
  | { kind: "iou"; totalCents: bigint; debtorHandle: string };

export interface CreateExpenseInput {
  scope: TabScope;
  eventId: string;
  payerHandle: string;
  label: string;
  spec: SplitSpec;
  status: "open" | "pending";
  now: number;
}

export interface CreateExpenseResult {
  expense: TabExpense;
  duplicate: boolean;
  remainderCents: bigint;
  firstInGroup: boolean;
  payerStreak: number;
  bankQuipAllowed: boolean;
}

export interface CreateSettlementInput {
  scope: TabScope;
  requestEventId: string;
  payerHandle: string;
  payeeHandle: string;
  amountCents: bigint;
  rail: SettlementRail;
  purpose?: SettlementPurpose;
  note?: string | null;
  now: number;
  ttlMs?: number;
  immediate?: boolean;
  confirmEventId?: string | null;
}

export interface SettlementResult {
  settlement: TabSettlement;
  remainingCents: bigint;
  duplicate: boolean;
}

export interface PaymentActor {
  privyUserId: string;
  address: string;
}

export interface PaymentError {
  ok: false;
  code: string;
  message: string;
}

export type ExecutePaymentResult =
  | {
    ok: true;
    settlement: TabSettlement;
    signature: string | null;
    explorerUrl: string | null;
    remainingCents: bigint;
    alreadySettled?: boolean;
  }
  | {
    ok: false;
    code: "not_found" | "not_payer" | "not_pending" | "expired" | "live_payments_disabled"
      | "no_payer_wallet" | "no_payee_wallet" | "signer_paused" | "payee_paused" | "over_cap"
      | "insufficient_balance" | "insufficient_sol"
      | "balance_changed" | "relay_failed";
    message: string;
  };

export type PaymentVerifyResult =
  | {
    ok: true;
    settlement: TabSettlement;
    chainProof: "verified" | "pending" | "unavailable" | "not_applicable";
    provenance: "solana_usdc" | "external_confirmed" | "demo_simulated" | "pending_confirmation";
    explorerUrl: string | null;
  }
  | PaymentError;

export interface ReconciledPayment {
  settlement: TabSettlement;
  explorerUrl: string | null;
}

export const TAB_TYPO_GUARD_CENTS = 1_000_000n;
export const DEFAULT_MAX_LIVE_TRANSFER_CENTS = 50_000n;
export const DEFAULT_SETTLEMENT_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_NUDGE_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const BANK_QUIP_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
