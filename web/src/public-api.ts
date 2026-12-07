// The browser client for receipts, group boards, takes, market prices and the signed-in dashboard.
import { ApiError } from "./api.ts";
import { NO_OFFER, readOf } from "./lib/cards.ts";
import { legShares } from "./lib/payoff.ts";

/** How a call is scored against its market: pending until the cutoff, then right or wrong by how it resolved. */
export interface Grading {
  status: "pending" | "right" | "wrong";
  marketId: string;
  /** The market's question, as the venue words it. */
  title: string;
  /** The side the member's words took. */
  side: "yes" | "no";
  cutoffAt: number;
  ruleVersion: 1;
  /** How the market resolved, once it has. */
  result?: "yes" | "no";
  gradedAt?: number;
}

/** One member's record on a board, in rank order. `memberId` is opaque: the only way a profile finds its member. */
export interface BoardStanding {
  memberId: string;
  name: string;
  wins: number;
  losses: number;
  accuracyPct: number | null;
  /** Calls in a row: positive right, negative wrong, 0 none. */
  streak: number;
}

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
  /** How the call graded; absent on a receipt with no market to score it against, and on older servers. */
  verdict?: Grading;
  memberId?: string;
  /** The group's Telegram chat, when it has one to send people to. */
  telegramUrl?: string;
  trade?: {
    /** A paper basket never moved real money. */
    paper?: boolean;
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
  /** Every member's record, in rank order. Absent on older servers. */
  standings?: BoardStanding[];
  /** The group's Telegram chat, when it has one to send people to. */
  telegramUrl?: string;
  leaderboard: {
    name: string;
    mode?: "live" | "paper" | "mixed";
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
    memberId?: string;
    verdict?: Grading;
  }[];
}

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

/** Where a leg trades: a Phoenix 1x perp, a Jupiter prediction market, or a token swapped on Jupiter and held spot. */
export type VenueKind = "perp" | "event" | "spot";

/** One leg of a card, before anyone's in. */
export interface CardLeg {
  kind: VenueKind;
  /** "long nvda", "yes on nvda closes above $150 on dec 31", "buy sol spot" */
  label: string;
  /** The perp's Phoenix symbol, the event's Jupiter market ID, or the spot token's symbol. */
  symbol: string;
  side: "long" | "short" | "yes" | "no" | "buy";
  /** Perp leverage (1 by default; > 1 when explicitly chosen on isolated perps). */
  leverage?: number;
  /** What the leg does for the take. */
  reason: string;
}

/** One leg a member holds. */
export interface DashboardLeg extends CardLeg {
  spendUsd: number;
  /** "$142.00" a perp's or spot token's entry price, "44¢" an event leg's average price. */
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
  mode: "live" | "paper";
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

export interface PublicPortfolioHolding extends PortfolioHolding {
  allocationPct: number;
  /** Its leg on the take's basket; null for a spot holding not yet in the basket. */
  leg: CardLeg | null;
}

export interface PublicPortfolio {
  id: string;
  name: string;
  thesis: string;
  summary: string;
  engine: "model" | "deterministic";
  holdings: PublicPortfolioHolding[];
  leftOut: PortfolioLeftOut[];
  coverage: string;
  shortfall: string | null;
  cardText: string;
  asOf: number;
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
  /** One of Bluff's curated opening takes. */
  demo?: true;
  /** Researched portfolio when the take reads as a broad belief or came from /api/portfolio/build. */
  portfolio?: PublicPortfolio;
}

export interface PublicTakesResponse {
  takes: PublicTakeResponse[];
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

// --- Belief to portfolio (server/src/portfolio, POST /api/portfolio/build) ------------------------------------------

/** One holding the build put in: code decided it, its share and that it can be held; the model only wrote the why. */
export interface PortfolioHolding {
  /** The Phoenix or spot symbol, or the event's Jupiter market ID. */
  symbol: string;
  name: string;
  venueKind: VenueKind;
  side: "long" | "short" | "yes" | "no" | "buy";
  /** Its share of the portfolio in basis points; every holding's sum to 10,000. */
  targetBps: number;
  /** One plain line on why it fits the belief. */
  rationale: string;
}

/** Something the belief named or suggested that didn't go in, and why ("you asked to leave it out"). */
export interface PortfolioLeftOut {
  ticker: string;
  name?: string;
  reason: string;
}

export interface PortfolioBuildResponse {
  id: string;
  /** A short title for the portfolio. */
  name: string;
  /** The belief as given. */
  thesis: string;
  /** One sentence on the thesis the holdings express. */
  summary: string;
  holdings: PortfolioHolding[];
  leftOut: PortfolioLeftOut[];
  /** What the build looked at, in plain words. */
  coverage: string;
  /** Asked for more than could be held, or why there's no portfolio. */
  shortfall?: string;
  minCallUsd?: number | null;
  previewUsd?: number | null;
  /** The perp and event holdings as a public card: its payoff and receipt. */
  take?: PublicTakeResponse | null;
  /**
   * Who proposed the holdings. "take" is this page's fallback on a server without the portfolio route: the belief was
   * read as one take (POST /api/takes) and its legs are the holdings.
   */
  engine: "model" | "deterministic" | "take";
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
  source: "live" | "demo";
  /** Phoenix perps open for trading (active, with a mark). */
  perpCount: number;
  /** Jupiter markets open now. */
  eventCount: number;
  /** Curated Solana spot tokens with a fresh price. */
  spotCount: number;
  featuredPerps: {
    symbol: string;
    name: string;
    assetClass: string;
    markUsd: number;
    tickSize: number;
    isolatedOnly: boolean;
    maxLeverage: number;
    logoUri?: string;
    description?: string;
    displayColor?: string;
    earningsDates?: string[];
    circulatingSupply?: number;
  }[];
  featuredEvents: { marketId: string; eventTitle: string; title: string; yesCents: number; noCents: number; volumeUsd: number; closesAt: number }[];
  /** Every priced spot token, in the registry's order. */
  featuredSpots: { symbol: string; name: string; mint: string; markUsd: number; assetClass?: string; logoUri?: string }[];
  policySummary: PolicySummary;
}

export type ChartRange = "1D" | "1W" | "1M" | "3M" | "1Y" | "ALL";

export interface ChartPoint {
  t: number;
  price: number;
}

export interface MarketChartResponse {
  symbol: string;
  range: ChartRange;
  points: ChartPoint[];
  currentPrice: number | null;
  prevClose: number | null;
  changePct: number | null;
  high: number | null;
  low: number | null;
}

export interface SparklineItem {
  prices: number[];
  price: number | null;
  changePct: number | null;
}

export interface MarketSparklinesResponse {
  sparklines: Record<string, SparklineItem>;
}

export interface DashboardBuyInput {
  kind: "spot" | "perp" | "event";
  symbol: string;
  side: "buy" | "long" | "short" | "yes" | "no";
  amountUsd: number;
  /** Optional isolated perp leverage (1..maxLeverage); only valid when kind === "perp". */
  leverage?: number;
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

/** A call or fade to preview: a fade takes the whole card; `walletAddress` adds a check of its USDC. */
export interface GuardVerificationInput extends CardActionInput {
  walletAddress?: string;
}

// --- Agents and watchers (the server's /api/dashboard/agents routes) --------------------------------------------

/** What a trigger agent watches: a price or an event's odds crossing a line, and the trade it readies when it does. */
export interface DashboardAgentTrigger {
  kind: "price" | "odds";
  symbol: string;
  direction: "above" | "below";
  targetValue: number;
  currentValue: number | null;
  action?: { side: "buy" | "long" | "short" | "yes" | "no"; amountUsd: number; leverage?: number };
}

/** One "make focal your ___" agent: an analyst on a beat, or a watcher on a trigger. It texts; it never trades alone. */
export interface DashboardAgent {
  id: string;
  name: string;
  /** The mandate as the member put it. */
  focus: string;
  kind: "analyst" | "trigger";
  symbols: string[];
  status: "live" | "paused" | "triggered";
  trigger: DashboardAgentTrigger | null;
  lastCheckedAt: number | null;
  lastAlertAt: number | null;
  lastAlertText: string | null;
  createdAt: number;
}

export interface DashboardAgentsResponse {
  agents: DashboardAgent[];
}

export interface DashboardAgentMutationResponse {
  agent: DashboardAgent;
  agents: DashboardAgent[];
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

export function fetchBoard(groupId: string, key: string | null, memberId?: string) {
  const query = new URLSearchParams();
  if (key) query.set("k", key);
  if (memberId) query.set("member", memberId);
  return request<PublicBoardResponse>("GET", `/api/groups/${encodeURIComponent(groupId)}/board${query.size ? `?${query}` : ""}`);
}

export const fetchDashboardSummary = (token: string) =>
  request<DashboardSummaryResponse>("GET", "/api/dashboard/summary", undefined, token);

/** Folds an open position (DashboardPosition.id); the server needs the explicit confirm. */
export const foldDashboardPosition = (positionId: string, token: string) =>
  request<DashboardFoldResponse>("POST", "/api/dashboard/fold", { positionId, confirm: true }, token);

/** Calls or fades an open card (DashboardOpenCard.offerId) with the same guards as the chat. */
export const actOnDashboardCard = (offerId: string, input: CardActionInput, token: string) =>
  request<DashboardActionResponse>("POST", "/api/dashboard/action", { offerId, ...input }, token);

/** Buys, shorts, or takes a side on one asset directly from /dashboard under the member's private scope. */
export const buyDashboardAsset = (input: DashboardBuyInput, token: string) =>
  request<DashboardActionResponse>("POST", "/api/dashboard/buy", input, token);

/** The member's agents and watchers. */
export const fetchDashboardAgents = (token: string) =>
  request<DashboardAgentsResponse>("GET", "/api/dashboard/agents", undefined, token);

/** Makes focal a new agent from a plain-English mandate ("cover everything on NVDA"). */
export const createDashboardAgent = (input: { focus: string; name?: string }, token: string) =>
  request<DashboardAgentMutationResponse>("POST", "/api/dashboard/agents", input, token);

/** Pauses an agent, or sets it live again (which re-arms a triggered one). */
export const setDashboardAgentStatus = (id: string, status: "live" | "paused", token: string) =>
  request<DashboardAgentMutationResponse>("POST", "/api/dashboard/agents/status", { id, status }, token);

/** Removes an agent; the answer is the list without it. */
export const deleteDashboardAgent = (id: string, token: string) =>
  request<DashboardAgentsResponse>("POST", "/api/dashboard/agents/delete", { id }, token);

/** Reads and prices a take; 429 when the studio is busy. */
export const submitPublicTake = (input: TakeInput) => request<PublicTakeResponse>("POST", "/api/takes", input);

/**
 * Reads a belief into a researched Solana portfolio. The live server returns a PublicTakeResponse with an attached
 * `portfolio` payload (which we unwrap into PortfolioBuildResponse); test fixtures may return PortfolioBuildResponse
 * directly. On a server without the portfolio route (404) the belief is priced as one take instead.
 */
export async function buildPortfolio(belief: string, amountUsd?: number): Promise<PortfolioBuildResponse> {
  try {
    const raw = await request<PortfolioBuildResponse | PublicTakeResponse>(
      "POST",
      "/api/portfolio/build",
      amountUsd === undefined ? { belief } : { belief, amountUsd },
    );
    if ("holdings" in raw && Array.isArray(raw.holdings)) return raw;
    const take = raw as PublicTakeResponse;
    if (take.portfolio) {
      const p = take.portfolio;
      return {
        id: p.id,
        name: p.name,
        thesis: p.thesis,
        summary: p.summary,
        holdings: p.holdings,
        leftOut: p.leftOut,
        coverage: p.coverage,
        ...(p.shortfall ? { shortfall: p.shortfall } : {}),
        minCallUsd: take.minCallUsd,
        previewUsd: take.previewUsd,
        take,
        engine: p.engine,
      };
    }
    return portfolioOfTake(take);
  } catch (e) {
    if (!(e instanceof PublicApiError && e.status === 404)) throw e;
  }
  return portfolioOfTake(await submitPublicTake({ text: belief, source: "web" }));
}

/** A priced take as a portfolio: its legs, each its share of the preview (equal when the split can't be read). */
export function portfolioOfTake(take: PublicTakeResponse): PortfolioBuildResponse {
  const shares = take.previewUsd ? legShares(take, take.previewUsd) : null;
  const total = shares?.reduce((sum, share) => sum + share, 0) ?? 0;
  const bps = take.legs.map((_, i) => (shares && total > 0 ? Math.round((shares[i]! / total) * 10_000) : Math.floor(10_000 / take.legs.length)));
  if (bps.length) bps[bps.length - 1]! += 10_000 - bps.reduce((sum, b) => sum + b, 0);
  return {
    id: take.id,
    name: take.quote,
    thesis: take.quote,
    summary: readOf(take) ?? "",
    holdings: take.legs.map((leg, i) => ({
      symbol: leg.symbol, name: leg.label, venueKind: leg.kind, side: leg.side, targetBps: bps[i]!, rationale: leg.reason,
    })),
    leftOut: [],
    coverage: "Read as one take and priced on Phoenix and Jupiter.",
    ...(take.legs.length ? {} : { shortfall: NO_OFFER[take.noOfferReason ?? ""] ?? "nothing to back this one with yet." }),
    minCallUsd: take.minCallUsd,
    previewUsd: take.previewUsd,
    take,
    engine: "take",
  };
}

/** The Live Arena: the newest public takes. */
export const fetchPublicTakes = () => request<PublicTakesResponse>("GET", "/api/takes");

export const fetchPublicTake = (id: string) => request<PublicTakeResponse>("GET", `/api/takes/${encodeURIComponent(id)}`);

/** The live markets strip: what Bluff can put a call into now, and the signing policy's facts. */
export const fetchLiveMarkets = () => request<LiveMarketsResponse>("GET", "/api/markets/live");

export const fetchMarketChart = (symbol: string, range: ChartRange = "1M") =>
  request<MarketChartResponse>("GET", `/api/markets/chart?symbol=${encodeURIComponent(symbol)}&range=${encodeURIComponent(range)}`);

export const fetchMarketSparklines = (symbols: readonly string[]) =>
  request<MarketSparklinesResponse>("GET", `/api/markets/sparklines?symbols=${encodeURIComponent(symbols.join(","))}`);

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
