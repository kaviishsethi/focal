// Live authenticated read-only HTTP routes for group tabs and P2P USDC payment receipts:
//
//   GET  /api/tabs/:app/:groupId     observed member of (app, groupId); display names only
//   GET  /api/payments/:id           participant-only (payer or payee) receipt & status
//   GET  /api/payments/:id/verify    participant-only; live on-chain / provenance verification
//
// Payments are confirmed and executed directly in chat from the member's focal Privy wallet.
// Every route requires a verified Privy access token (bearer), answers with Cache-Control: no-store
// (respond.ts), and never returns raw phone numbers, emails, wallet addresses, or handle digits.
import type { IncomingMessage, ServerResponse } from "node:http";
import { cleanChatText } from "../basket/render.ts";
import type { ChatMembers } from "../bot/members.ts";
import { daysSince } from "../bot/tab-voice.ts";
import { isHandleFallback } from "../bot/transport.ts";
import {
  formatCents,
  formatCentsDecimal,
  type PaymentError,
  type PaymentService,
  type TabSettlement,
  type TabStore,
} from "../ledger/index.ts";
import { explorerUrl, type Cluster } from "../receipts/memo.ts";
import type { ChatApp, ChatIdentities } from "../wallets/identities.ts";
import { identify, type Identity, type PrivySdk } from "../wallets/privy.ts";
import { bearerOf, fail, json, segment } from "./respond.ts";

export type PaymentsApi = (request: IncomingMessage, response: ServerResponse, path: string) => Promise<void>;

export const paymentsApiPrefixes = ["/api/tabs/", "/api/payments/"] as const;

export interface PaymentsApiDeps {
  store: TabStore;
  payments: PaymentService;
  members: Pick<ChatMembers, "list" | "roster">;
  identities: Pick<ChatIdentities, "member">;
  /** Privy, for bearer auth; without it live routes answer 503. */
  privy: PrivySdk | null;
  /** Solana cluster used for explorer links on submitted/settled payments. */
  cluster?: Cluster;
  /** Test seams. */
  identify?: (token: string) => Promise<Identity | null>;
  now?: () => number;
  logger?: Pick<Console, "warn">;
}

const isLiveApp = (value: string | undefined): value is ChatApp => value === "imessage" || value === "telegram";

function sanitizeDisplayName(name: string): string {
  if (isHandleFallback(name)) return "member";
  const cleaned = cleanChatText(name).trim();
  if (!cleaned || cleaned.includes("@") || /^\+?\d{7,}$/.test(cleaned)) return "member";
  return cleaned;
}

/**
 * Display-name resolver for a group: never exposes phone numbers, emails, wallet addresses, or
 * handle fallback digits ("…1234"). Colliding names are disambiguated by number ("sam", "sam 2").
 */
function displayNames(members: Pick<ChatMembers, "roster">, app: ChatApp, groupId: string): (handle: string) => string {
  const { people, of } = members.roster(app, groupId, []);
  const taken = new Set(people.map(({ name }) => sanitizeDisplayName(name)));
  const next = new Map<string, number>();
  const numbered = (name: string) => {
    let n = next.get(name) ?? 2;
    while (taken.has(`${name} ${n}`)) n++;
    return { n, label: `${name} ${n}` };
  };
  const labels = new Map<string, string>();
  for (const person of people) {
    const name = sanitizeDisplayName(person.name);
    if (!next.has(name)) {
      next.set(name, 2);
      labels.set(person.key, name);
      continue;
    }
    const { n, label } = numbered(name);
    next.set(name, n + 1);
    taken.add(label);
    labels.set(person.key, label);
  }
  return (handle) => {
    const person = of(handle);
    const name = sanitizeDisplayName(person.name);
    return labels.get(person.key) ?? (taken.has(name) ? numbered(name).label : name);
  };
}

function statusForPaymentError(error: PaymentError): number {
  switch (error.code) {
    case "not_found":
      return 404;
    case "forbidden":
      return 403;
    case "invalid_transaction":
      return 400;
    case "expired":
      return 410;
    case "live_payments_disabled":
    case "rpc_unavailable":
      return 503;
    default:
      return 409;
  }
}

function messageForPaymentError(error: PaymentError): string {
  switch (error.code) {
    case "overpayment":
    case "over_owed":
    case "balance_changed":
      return "that balance changed. ask focal for a fresh payment in the chat.";
    case "live_payments_disabled":
      return "on-chain payments aren't enabled on this server yet.";
    case "expired":
      return "that payment expired. ask focal for a new one in the chat.";
    default:
      return error.message.toLowerCase();
  }
}

function paymentError(response: ServerResponse, error: PaymentError): void {
  json(response, statusForPaymentError(error), { error: messageForPaymentError(error), code: error.code });
}

function isSettlementExpired(settlement: TabSettlement, at: number): boolean {
  return settlement.status === "expired"
    || ((settlement.status === "requested" || settlement.status === "prepared") && at > settlement.expiresAt);
}

export function createPaymentsApi({
  store,
  payments,
  members,
  identities,
  privy,
  cluster = "mainnet-beta",
  identify: who = privy ? (token) => identify(privy, token) : undefined,
  now = Date.now,
  logger = console,
}: PaymentsApiDeps): PaymentsApi {
  async function authenticate(request: IncomingMessage, response: ServerResponse): Promise<(Identity & { handle: string }) | null> {
    if (!who) {
      fail(response, 503, "sign-in isn't set up here.");
      return null;
    }
    const token = bearerOf(request);
    const identity = token ? await who(token) : null;
    if (!identity) {
      fail(response, 401, "sign in first.");
      return null;
    }
    if (!identity.handle) {
      fail(response, 403, "add your phone number first.");
      return null;
    }
    return { ...identity, handle: identity.handle };
  }

  function participantRole(settlement: TabSettlement, identity: Identity & { handle: string }): "payer" | "payee" | null {
    if (settlement.app === "demo") return null;
    const payerMember = identities.member(settlement.app, settlement.payerHandle);
    const payeeMember = identities.member(settlement.app, settlement.payeeHandle);
    const isPayer = payerMember === identity.handle
      && (!settlement.payerPrivyId || settlement.payerPrivyId === identity.privyUserId);
    if (isPayer) return "payer";
    const isPayee = payeeMember === identity.handle
      && (!settlement.payeePrivyId || settlement.payeePrivyId === identity.privyUserId);
    if (isPayee) return "payee";
    return null;
  }

  function explorerFor(settlement: TabSettlement): string | null {
    if ((settlement.status !== "settled" && settlement.status !== "submitted") || !settlement.signature) return null;
    const record = settlement.rail === "usdc" ? store.loadUsdc(settlement.id) : undefined;
    return explorerUrl(settlement.signature, record?.cluster ?? cluster);
  }

  async function handleTabs(request: IncomingMessage, response: ServerResponse, parts: readonly string[]): Promise<void> {
    if (request.method !== "GET" || parts.length !== 3) {
      request.resume();
      return fail(response, 404);
    }
    request.resume();
    const app = parts[1];
    const groupId = segment(parts[2]);
    if (!isLiveApp(app) || groupId === undefined) return fail(response, 404);

    const identity = await authenticate(request, response);
    if (!identity) return;

    const observed = members.list(app, groupId);
    const isMember = observed.some(({ handle }) => identities.member(app, handle) === identity.handle);
    if (!isMember) return fail(response, 403, "you aren't a member of that group.");

    const at = now();
    const snapshot = store.getSnapshot({ app, groupId }, at);
    const nameOf = displayNames(members, app, groupId);
    json(response, 200, {
      expenses: snapshot.expenses.map((expense) => ({
        id: expense.id,
        payer: nameOf(expense.payerHandle),
        label: expense.label,
        totalCents: String(expense.totalCents),
        totalLabel: formatCents(expense.totalCents),
        status: expense.status,
        createdAt: expense.createdAt,
        shares: expense.shares.map((share) => ({
          member: nameOf(share.memberHandle),
          shareCents: String(share.shareCents),
          shareLabel: formatCents(share.shareCents),
        })),
      })),
      balances: snapshot.balances.map((balance) => ({
        from: nameOf(balance.fromHandle),
        to: nameOf(balance.toHandle),
        amountCents: String(balance.amountCents),
        amountDecimal: formatCentsDecimal(balance.amountCents),
        amountLabel: formatCents(balance.amountCents),
        pendingCents: String(balance.pendingCents),
        oldestOpenAt: balance.oldestOpenAt,
        days: daysSince(balance.oldestOpenAt, at),
      })),
      settlements: snapshot.settlements.map((settlement) => ({
        id: settlement.id,
        from: nameOf(settlement.payerHandle),
        to: nameOf(settlement.payeeHandle),
        amountCents: String(settlement.amountCents),
        amountDecimal: formatCentsDecimal(settlement.amountCents),
        amountLabel: formatCents(settlement.amountCents),
        rail: settlement.rail,
        purpose: settlement.purpose,
        status: settlement.status,
        note: settlement.note,
        createdAt: settlement.createdAt,
        expiresAt: settlement.expiresAt,
        settledAt: settlement.settledAt,
        signature: settlement.signature,
      })),
    });
  }

  async function handlePayments(request: IncomingMessage, response: ServerResponse, parts: readonly string[]): Promise<void> {
    request.resume();
    const id = segment(parts[1]);
    const leaf = parts[2];
    const route = `${request.method} ${leaf ?? ""}`.trim();
    const valid = id !== undefined && parts.length <= 3 && (route === "GET" || route === "GET verify");
    if (!valid) return fail(response, 404);

    const identity = await authenticate(request, response);
    if (!identity) return;

    const settlement = store.getSettlement(id);
    if (!settlement || settlement.app === "demo") return fail(response, 404);

    const role = participantRole(settlement, identity);
    if (!role) return fail(response, 403, "only participants can access this payment.");

    if (route === "GET") {
      if (isSettlementExpired(settlement, now())) {
        return json(response, 410, { error: "that payment expired. ask focal for a new one in the chat.", code: "expired" });
      }
      const nameOf = displayNames(members, settlement.app, settlement.groupId);
      return json(response, 200, {
        id: settlement.id,
        role,
        from: nameOf(settlement.payerHandle),
        to: nameOf(settlement.payeeHandle),
        amountCents: String(settlement.amountCents),
        amountDecimal: formatCentsDecimal(settlement.amountCents),
        amountLabel: formatCents(settlement.amountCents),
        rail: settlement.rail,
        purpose: settlement.purpose,
        status: settlement.status,
        note: settlement.note,
        livePaymentsEnabled: payments.livePaymentsEnabled,
        expiresAt: settlement.expiresAt,
        settledAt: settlement.settledAt,
        signature: settlement.signature,
        explorerUrl: explorerFor(settlement),
      });
    }

    const verified = await payments.verifyPayment(id);
    if (!verified.ok) return paymentError(response, verified);
    return json(response, 200, {
      settlementId: verified.settlement.id,
      status: verified.settlement.status,
      chainProof: verified.chainProof,
      provenance: verified.provenance,
      signature: verified.settlement.signature,
      explorerUrl: verified.explorerUrl,
    });
  }

  return async (request, response, path) => {
    try {
      const normalized = path.replace(/(?<=.)\/+$/, "");
      const parts = normalized.split("/").slice(2);
      if (parts[0] === "tabs") return await handleTabs(request, response, parts);
      if (parts[0] === "payments") return await handlePayments(request, response, parts);
      request.resume();
      fail(response, 404);
    } catch {
      logger.warn("payments API request failed");
      if (!response.headersSent && !response.destroyed) json(response, 500, { error: "something broke" });
    }
  };
}
