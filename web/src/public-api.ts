// The public pages' client: a stamped belief receipt, a group's scoreboard, the demo sandbox, the Take Studio and
// Live Arena (with a guard preview of a call), the live markets strip, a wallet's balance, and the dashboard. Anyone with the link can read the public ones without signing in. A real group's
// board link carries its share key (`?k=`), passed through as is; the demo keeps each viewer's own sandbox by a
// cookie, and the demo dashboard is that same sandbox. The shapes here are the contract both sides share
// (server/src/http/public-api.ts, dashboard.ts, dashboard-api.ts, takes.ts, markets-live.ts, guard-preview.ts and
// wallet-read.ts): change both together.
import { ApiError } from "./api.ts";

export interface PublicReceiptResponse {
  beliefId: string;
  groupId: string;
  memberName: string;
  quote: string;
  kind: "price" | "event";
  subject: string | null;
  direction: string | null;
  claim: string | null;
  stance: string | null;
  horizon: string;
  confidence: string;
  beliefAt: number;
  commitmentHash: string;
  memoText: string;
  status: "stamped" | "local" | "failed";
  signature: string | null;
  signerAddress: string | null;
  explorerUrl: string | null;
  stampedAt: number | null;
  hashValid: boolean;
  onChainVerified: boolean | null;
  /** The exact bytes the commitment hashes, for a v2 receipt; null for an older (v1) one. */
  canonicalPayloadJson: string | null;
  cardPngUrl: string;
  trade?: {
    status: "open" | "won" | "lost" | "closed" | "all_talk";
    legs: { label: string; amountLabel: string }[];
    pnlLabel: string | null;
    pnlDirection: "up" | "down" | "flat";
  };
}

export interface PublicBoardResponse {
  groupId: string;
  groupLabel: string;
  updatedAt: number;
  cardPngUrl: string;
  leaderboard: {
    name: string;
    pnlLabel: string;
    pnlDirection: "up" | "down" | "flat";
    volumeLabel: string;
    openCount: number;
    closedCount: number;
    hitRatePct: number | null;
    beliefsLogged: number;
  }[];
  allTalk: {
    name: string;
    beliefsLogged: number;
    hitRatePct: number | null;
    latestQuote: string;
    latestAt: number;
  }[];
  rivalries: {
    offerId: string;
    quote: string;
    subject: string;
    leader: "callers" | "faders" | "tied";
    settled: boolean;
    cardPngUrl: string;
    callers: { name: string; amountLabel: string; pnlLabel: string }[];
    faders: { name: string; amountLabel: string; pnlLabel: string }[];
  }[];
  receipts: {
    beliefId: string;
    shortHash: string;
    memberName: string;
    quote: string;
    status: "stamped" | "local" | "failed";
    explorerUrl: string | null;
    beliefAt: number;
    url: string;
  }[];
}

export interface DemoMessage {
  id: string;
  senderId: string; // "bluff" or member id
  senderName: string;
  text: string;
  at: number;
  replyTo?: string;
  reactions: { emoji: string; by: string }[];
  isCard?: boolean;
  offerId?: string;
  receiptUrl?: string;
  /** A tab payment or direct send Bluff asked to confirm in the demo: one wallet confirm button under the message. */
  payAction?: {
    settlementId: string;
    amountLabel: string;
    payer: string;
    payerHandle: string;
    payee: string;
    purpose?: "tab" | "send";
    settled: boolean;
  };
}

// --- The group's tab in the demo (server/src/http/demo-sandbox.ts) -----------------------------------

/** Who owes whom, net. Names are what the chat shows; handles are the members' chat handles. */
export interface DemoTabBalance {
  from: string;
  fromHandle: string;
  to: string;
  toHandle: string;
  amountUsd: number;
  amountLabel: string;
  /** How long the oldest part of it has been open. */
  days: number;
  /** What's already on its way (claimed, or paid and waiting on a confirm). */
  pendingUsd: number;
}

export interface DemoTabPendingSettlement {
  id: string;
  from: string;
  fromHandle: string;
  to: string;
  toHandle: string;
  amountUsd: number;
  amountLabel: string;
  rail: "demo" | "external" | "usdc";
  purpose?: "tab" | "send";
  status: string;
  note: string | null;
}

export interface DemoTabExpense {
  id: string;
  payer: string;
  label: string;
  totalLabel: string;
  status: string;
}

export interface DemoTabState {
  balances: DemoTabBalance[];
  pendingSettlements: DemoTabPendingSettlement[];
  recentExpenses: DemoTabExpense[];
}

export interface DemoStateResponse {
  groupId: string;
  members: { id: string; name: string; balanceUsd: string }[];
  messages: DemoMessage[];
  markets: {
    perps: { symbol: string; markUsd: string; changePct: number }[];
    events: { marketId: string; title: string; yesPriceCents: number; resolved: "yes" | "no" | null }[];
  };
  board: PublicBoardResponse;
  tab?: DemoTabState;
}

export type DemoMarketMove =
  | { kind: "perp"; symbol: string; deltaPct: number }
  | { kind: "event"; marketId: string; resolve: "yes" | "no" };

// --- Dashboard (server/src/http/dashboard.ts, dashboard-api.ts) -------------------------------------

export type SourceKind = "imessage" | "telegram" | "web" | "x";

export type PnlDirection = "up" | "down" | "flat";

/** A Payoff (basket/payoff.ts) in dollars, rounded to cents. */
export interface PayoffView {
  totalCostUsd: number;
  maxLossUsd: number;
  scenarios: { kind: "against" | "flat" | "thesis_hits"; label: "wrong" | "flat" | "right"; pnlUsd: number; returnPct: number; summary: string }[];
  curve: { kind: "moves"; points: { movePct: number; pnlUsd: number }[] } | { kind: "binary"; rightUsd: number; wrongUsd: number };
}

/** One leg of a card, before anyone's in. */
export interface CardLeg {
  kind: "perp" | "event";
  /** "long nvda", "yes on nvda closes above $150 on dec 31" */
  label: string;
  /** The perp's Phoenix symbol, or the event's Jupiter market ID. */
  symbol: string;
  side: "long" | "short" | "yes" | "no";
  /** What the leg does for the take. */
  reason: string;
}

/** One leg a member holds. */
export interface DashboardLeg extends CardLeg {
  spendUsd: number;
  /** "$142.00" a perp's entry mark, "44¢" an event leg's average price. */
  entryLabel: string;
  /** The mark or mid now, "resolved yes", or "—" when it can't be read this moment. */
  markLabel: string;
  pnlUsd: number;
}

export interface DashboardPosition {
  /** The opening confirmation: what foldDashboardPosition takes. */
  id: string;
  /** The offer called: the card's, or its fade's or leg's. */
  offerId: string;
  /** The card it's on. */
  cardOfferId: string;
  side: "call" | "fade";
  source: SourceKind;
  groupId: string;
  groupLabel: string;
  quote: string;
  authorName: string;
  openedAt: number;
  amountUsd: number;
  currentValueUsd: number;
  pnlUsd: number;
  pnlPct: number;
  pnlDirection: PnlDirection;
  legs: DashboardLeg[];
  /** The payoff at the amount called; null when the basket can't be sized at it again. */
  payoff: PayoffView | null;
  /** The take's receipt (/r/:receiptId). */
  receiptId: string | null;
  explorerUrl: string | null;
}

export interface DashboardOpenCard {
  offerId: string;
  source: SourceKind;
  groupId: string;
  groupLabel: string;
  quote: string;
  authorName: string;
  legs: CardLeg[];
  minCallUsd: number;
  /** The amount the payoff is shown at: $20, or the minimum rounded up when that's more. */
  previewUsd: number;
  payoff: PayoffView;
  expiresAt: number;
  callersCount: number;
  fadersCount: number;
  receiptId: string | null;
}

export interface DashboardSettledItem {
  id: string;
  /** A basket that closed (folded, or every leg resolved), or a take said with nothing on it that got scored. */
  kind: "position" | "take";
  side: "call" | "fade" | null;
  source: SourceKind;
  groupLabel: string;
  quote: string;
  outcome: "right" | "wrong" | "closed";
  verdictLine: string;
  pnlUsd: number | null;
  pnlDirection: PnlDirection;
  settledAt: number;
  receiptId: string | null;
}

export interface DashboardSummaryResponse {
  mode: "live" | "paper" | "demo";
  member: {
    displayName: string;
    walletAddress: string | null;
    signer: "none" | "pending" | "active";
    paused: boolean;
    /** USDC in the wallet; null when it can't be read. */
    balanceUsd: number | null;
    connectedSources: SourceKind[];
  };
  metrics: {
    totalDeployedUsd: number;
    /** Cash plus what the open baskets are worth (just the baskets when the balance can't be read). */
    totalEquityUsd: number;
    unrealizedPnlUsd: number;
    realizedPnlUsd: number;
    netPnlUsd: number;
    pnlDirection: PnlDirection;
    openCount: number;
    closedCount: number;
    hitRatePct: number | null;
    beliefsLogged: number;
    allTalkCount: number;
  };
  positions: DashboardPosition[];
  openCards: DashboardOpenCard[];
  settled: DashboardSettledItem[];
  rivalries: PublicBoardResponse["rivalries"];
}

export interface DashboardActionResponse {
  /** The new position's ID, for a later fold. */
  positionId: string;
  /** What Bluff said about it, as the chat would. */
  message: string;
  summary: DashboardSummaryResponse;
}

export interface DashboardFoldResponse {
  realizedPnlUsd: number;
  pnlDirection: PnlDirection;
  message: string;
  summary: DashboardSummaryResponse;
}

/** A call or fade: `dropLeg` drops one kind of a two-leg card's legs (a call only). Whole cents, at most $10,000. */
export interface CardActionInput {
  side: "call" | "fade";
  amountUsd: number;
  dropLeg?: "perp" | "event";
}

// --- Take Studio and Live Arena (server/src/http/takes.ts) -------------------------------------------

export interface PublicTakeBelief {
  kind: "price" | "event";
  /** A price take's asset ("nvidia"), or an event take's claim. */
  subject: string;
  direction: "up" | "down" | null;
  stance: "yes" | "no" | null;
  horizon: string;
  confidence: "high" | "medium" | "low";
  /** The hedge as typed ("lowkey"), or null. */
  tell: string | null;
}

export interface PublicTakeResponse {
  id: string;
  source: SourceKind;
  quote: string;
  authorName: string;
  url: string | null;
  beliefs: PublicTakeBelief[];
  legs: CardLeg[];
  minCallUsd: number | null;
  previewUsd: number | null;
  payoff: PayoffView | null;
  receiptId: string | null;
  cardPngUrl: string;
  callersCount: number;
  fadersCount: number;
  createdAt: number;
  /** Why there's no basket (no take in the words, no market for it); absent with one. */
  noOfferReason?: string;
  /** One of Bluff's curated opening takes: its call and fade counts start from seeded demo numbers. */
  demo?: true;
}

export interface PublicTakesResponse {
  takes: PublicTakeResponse[];
}

export interface PublicTakeActResponse {
  takeId: string;
  positionId: string;
  /** What Bluff said in the demo chat. */
  message: string;
  summary: DashboardSummaryResponse;
}

/**
 * A take's words (3 to 280 characters), or a link to a post on X (x.com or twitter.com /<user>/status/<id>) in `text`
 * or `url`, which the server reads through X's oEmbed: 422 when the post is private or deleted, 502 when X is down.
 * Words given with a post's link are taken as they are, tagged as that post.
 */
export interface TakeInput {
  text?: string;
  source?: SourceKind;
  /** Up to 32 characters; "anon" without one. */
  authorName?: string;
  /** An http(s) link back to the take. */
  url?: string;
}

// --- Live markets, guard preview and wallet reads (markets-live.ts, guard-preview.ts, wallet-read.ts) ------------

export interface PolicySummary {
  /** Every program a Bluff-signed transaction may call at the top level. */
  allowedPrograms: { name: string; programId: string }[];
  /** Rules that allow an SPL Token Transfer or TransferChecked: none, so no token can be sent anywhere. */
  transferRulesCount: number;
  /** Whether the System program (a SOL transfer) is allowed. */
  systemTransferAllowed: boolean;
  maxLeverage: number;
}

export interface LiveMarketsResponse {
  asOf: number;
  /** "live": Phoenix and Jupiter as last read. "demo": their seeded stand-ins, while the live venues aren't fresh. */
  source: "live" | "demo";
  /** Phoenix perps open for a 1x leg (active, with a mark). */
  perpCount: number;
  /** Jupiter markets open now. */
  eventCount: number;
  featuredPerps: { symbol: string; name: string; assetClass: string; markUsd: number; tickSize: number; isolatedOnly: boolean }[];
  featuredEvents: { marketId: string; eventTitle: string; title: string; yesCents: number; noCents: number; volumeUsd: number; closesAt: number }[];
  policySummary: PolicySummary;
}

export interface WalletBalanceResponse {
  address: string;
  cluster: "mainnet-beta" | "devnet";
  solBalance: number;
  usdcBalance: number;
  /** The RPC's hostname only ("ny.rpc.orbitflare.com"): never its path or query, where a key would be. */
  rpcHost: string;
}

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

/** A call or fade to preview: a fade takes the whole card; `walletAddress` adds a check of its USDC. */
export interface GuardVerificationInput extends CardActionInput {
  walletAddress?: string;
}

// --- Read-only payment receipt & status (the server's /api/payments routes) -------------------------
// Payments are confirmed and executed directly in chat from the member's Bluff Privy wallet.
// Cents come as decimal strings ("2100"), exact past a JS number's range; the page shows only the labels.

/** One payment receipt, as the signed-in payer or payee sees it. Anyone else gets a 403. */
export interface PaymentView {
  id: string;
  role: "payer" | "payee";
  from: string;
  to: string;
  amountCents: string;
  amountDecimal: string;
  amountLabel: string;
  rail: string;
  purpose?: "tab" | "send";
  status: string;
  note?: string | null;
  /** Whether this server executes live USDC transfers from members' Privy wallets. */
  livePaymentsEnabled: boolean;
  expiresAt: number;
  settledAt: number | null;
  signature: string | null;
  explorerUrl: string | null;
}

export interface VerifiedPayment {
  settlementId: string;
  status: string;
  chainProof: unknown;
  provenance: unknown;
  signature: string | null;
  explorerUrl: string | null;
}

// --- Requests ----------------------------------------------------------------------------------------

/** A refused request, with the line the server said about it ("you're already in.") when it said one. */
export class PublicApiError extends ApiError {
  readonly reason: string | null;

  constructor(status: number, reason: string | null) {
    super(status);
    this.reason = reason;
  }
}

async function request<T>(method: "GET" | "POST", path: string, body?: unknown, token?: string | null): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const said = await res.json().then((parsed: { error?: unknown }) => (typeof parsed.error === "string" ? parsed.error : null), () => null);
    throw new PublicApiError(res.status, said);
  }
  return (await res.json()) as T;
}

export const fetchReceipt = (id: string) => request<PublicReceiptResponse>("GET", `/api/receipts/${encodeURIComponent(id)}`);

/** The /demo sandbox's group: its board needs no share key. */
export const demoGroupId = "demo-harbor-crew";

export const fetchBoard = (groupId: string, key: string | null) =>
  request<PublicBoardResponse>("GET", `/api/groups/${encodeURIComponent(groupId)}/board${key ? `?k=${encodeURIComponent(key)}` : ""}`);

export const fetchDemoState = () => request<DemoStateResponse>("GET", "/api/demo/state");

export const sendDemoMessage = (input: { memberId: string; text: string; replyTo?: string }) =>
  request<DemoStateResponse>("POST", "/api/demo/message", input);

export const sendDemoReaction = (input: { memberId: string; messageId: string; emoji: string }) =>
  request<DemoStateResponse>("POST", "/api/demo/react", input);

export const moveDemoMarket = (move: DemoMarketMove) => request<DemoStateResponse>("POST", "/api/demo/market", move);

/** Confirms and executes a demo wallet payment or direct send as its payer. */
export const payDemoSettlement = (settlementId: string) => request<DemoStateResponse>("POST", "/api/demo/pay", { settlementId });

export const resetDemo = () => request<DemoStateResponse>("POST", "/api/demo/reset", {});

/** The dashboard's routes: a signed-in member's with their Privy access token, else the demo account's. */
const dashboardPath = (token: string | null | undefined, route: "summary" | "action" | "fold") =>
  token ? `/api/dashboard/${route}` : `/api/dashboard/demo/${route}`;

/** The member's portfolio with a Privy access token; without one, the demo account in this visitor's /demo session. */
export const fetchDashboardSummary = (token?: string | null) =>
  request<DashboardSummaryResponse>("GET", dashboardPath(token, "summary"), undefined, token);

/** Folds an open position (DashboardPosition.id); the server needs the explicit confirm. */
export const foldDashboardPosition = (positionId: string, token?: string | null) =>
  request<DashboardFoldResponse>("POST", dashboardPath(token, "fold"), { positionId, confirm: true }, token);

/** Calls or fades an open card (DashboardOpenCard.offerId) with the same guards as the chat. */
export const actOnDashboardCard = (offerId: string, input: CardActionInput, token?: string | null) =>
  request<DashboardActionResponse>("POST", dashboardPath(token, "action"), { offerId, ...input }, token);

/** Reads and prices a take; 429 when the studio is busy. */
export const submitPublicTake = (input: TakeInput) => request<PublicTakeResponse>("POST", "/api/takes", input);

/** The Live Arena: the newest public takes. */
export const fetchPublicTakes = () => request<PublicTakesResponse>("GET", "/api/takes");

export const fetchPublicTake = (id: string) => request<PublicTakeResponse>("GET", `/api/takes/${encodeURIComponent(id)}`);

/** Calls or fades a public take in this visitor's /demo session: it lands on their demo dashboard. */
export const actOnPublicTake = (id: string, input: CardActionInput) =>
  request<PublicTakeActResponse>("POST", `/api/takes/${encodeURIComponent(id)}/act`, input);

/** The live markets strip: what Bluff can put a call into now, and the signing policy's facts. */
export const fetchLiveMarkets = () => request<LiveMarketsResponse>("GET", "/api/markets/live");

/** A Solana wallet's SOL and USDC, read-only; 400 for an address that isn't one, 502 when the RPC is down. */
export const fetchWalletBalance = (address: string) =>
  request<WalletBalanceResponse>("GET", `/api/wallet/balance?address=${encodeURIComponent(address)}`);

/** What a call or fade on a public take would put where, checked against Bluff's guards. Nothing is signed. */
export const verifyTakePlan = (id: string, input: GuardVerificationInput) =>
  request<GuardVerificationResponse>("POST", `/api/takes/${encodeURIComponent(id)}/verify`, input);

const paymentPath = (id: string, route = "") => `/api/payments/${encodeURIComponent(id)}${route}`;

/** A payment receipt, for its payer or payee only (403 for anyone else, 404 when there's none). */
export const fetchPayment = (id: string, bearerToken: string) =>
  request<PaymentView>("GET", paymentPath(id), undefined, bearerToken);

/** Reads the payment back from the chain. */
export const verifyPayment = (id: string, bearerToken: string) =>
  request<VerifiedPayment>("GET", paymentPath(id, "/verify"), undefined, bearerToken);
