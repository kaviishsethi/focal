// The public pages' API: a stamped belief receipt (/r/:id), a group's board (/g/:groupId), their
// share cards as PNGs, and the /demo sandbox. Anyone with a link can read these, so nothing here
// ever carries a phone number, a raw member ID or a hash anyone could rebuild from one: members
// appear by display name and group-scoped HMAC ID only, two alike told apart by number and never by
// digits (publicNames). Only a v2 or v3 receipt is ever served, its group and member hashes salted
// with a salt that never leaves Bluff. A v1 receipt is missing on every route: its fields and its
// commitment would let a sweep of phone numbers find who said it.
//
// A real group's board is a capability: its link carries `?k=`, an HMAC of the group ID under
// BLUFF_SHARE_SECRET, and without it the board and its card are a 404, so group IDs can't be walked.
// The demo group's board needs no key. A member's 1:1 chat with Bluff (isDmGroup) has no board at all, and its
// receipts never name its scope, which can carry their phone number.
//
// Every figure comes from the same code the chat answers from (readGroupState), so a number on a
// page is the number Bluff says in the group. The shapes are web/src/public-api.ts, verbatim.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Basket, Catalog } from "../basket/index.ts";
import { cleanChatText } from "../basket/render.ts";
import type { CatalogProvider } from "../bot/catalog.ts";
import { groupApp, knownResolutions, readGroupState } from "../bot/group-state.ts";
import type { GroupState, OpenPosition } from "../bot/group-state.ts";
import type { ChatMembers } from "../bot/members.ts";
import { isFadeOffer, parentOffer, readBasket } from "../bot/storage.ts";
import { isDmGroup, isHandleFallback } from "../bot/transport.ts";
import { renderBoardCardPng, renderReceiptCardPng, renderRivalryCardPng, renderTakeCardPng } from "../cards/index.ts";
import type { BoardCardData, ReceiptCardData, RivalryCardData } from "../cards/index.ts";
import type { ExecutionStorage } from "../execution/storage.ts";
import { canonicalJson, commitmentHash, formatMemo } from "../receipts/index.ts";
import type { BeliefReceipt, ReceiptService } from "../receipts/index.ts";
import { centsRounded, clip, signedMoney } from "../social/voice.ts";
import type { ForecastVerdict, FrozenForecast, LegSpend, Rivalry, SocialStorage } from "../social/index.ts";
import { legSpend } from "../tracking/holdings.ts";
import type { MarketState } from "../tracking/value.ts";
import { formatMoney } from "../basket/money.ts";
import type { ChatApp } from "../wallets/identities.ts";
import type { DemoSandbox, DemoSessionPool } from "./demo-sandbox.ts";
import { GuardPlanError } from "./guard-preview.ts";
import { buildLiveMarkets } from "./markets-live.ts";
import type { LiveMarketsResponse } from "./markets-live.ts";
import { allowCors, amountMicros, bearerOf, fail, json, keepSession, png, readJson, segment, sessionOf } from "./respond.ts";
import { portfolioBody, TakeLimitError, takeBody } from "./takes.ts";
import type { PublicTakeActResponse, TakeStudio } from "./takes.ts";
import { isSolanaAddress, publicRpcUrl, readWalletBalance, RpcReadError, usdcBaseUnits } from "./wallet-read.ts";
import { PostReadError } from "./x-post.ts";

// The JSON contract, copied verbatim from web/src/public-api.ts (the web app's client): change both together.
export interface PublicForecastVerdict {
  status: "pending" | "right" | "wrong";
  marketId: string;
  title: string;
  side: "yes" | "no";
  cutoffAt: number;
  ruleVersion: 1;
  result?: "yes" | "no";
  gradedAt?: number;
}

export interface PublicStandingRow {
  memberId: string;
  name: string;
  wins: number;
  losses: number;
  accuracyPct: number | null;
  streak: number;
}

export interface PublicReceiptResponse {
  beliefId: string;
  groupId: string;
  /** Group-scoped opaque HMAC ID matching board standings and receipt summaries; never a raw handle. */
  memberId?: string;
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
  /** The exact bytes the commitment hashes, for a v2 or v3 receipt; null for an older (v1) one. */
  canonicalPayloadJson: string | null;
  cardPngUrl: string;
  verdict?: PublicForecastVerdict;
  telegramUrl?: string;
  trade?: {
    status: "open" | "won" | "lost" | "closed" | "all_talk";
    legs: { label: string; amountLabel: string }[];
    pnlLabel: string | null;
    pnlDirection: "up" | "down" | "flat";
    paper?: boolean;
  };
}

export interface PublicBoardResponse {
  groupId: string;
  groupLabel: string;
  updatedAt: number;
  cardPngUrl: string;
  standings?: PublicStandingRow[];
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
    memberId?: string;
    memberName: string;
    quote: string;
    status: "stamped" | "local" | "failed";
    explorerUrl: string | null;
    beliefAt: number;
    url: string;
    verdict?: PublicForecastVerdict;
  }[];
}

export interface DemoTabBalance {
  from: string;        // display name
  fromHandle: string;  // demo handle id
  to: string;          // display name
  toHandle: string;    // demo handle id
  amountUsd: number;
  amountLabel: string; // formatCents output e.g. "$21"
  days: number;        // whole days since oldestOpenAt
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

export interface DemoSettlementVerifyResponse {
  ok: true;
  settlement: {
    id: string;
    from: string;
    to: string;
    amountLabel: string;
    rail: "demo" | "external" | "usdc";
    status: string;
    note: string | null;
    createdAt: number;
    settledAt: number | null;
  };
  provenance: "solana_usdc" | "external_confirmed" | "demo_simulated" | "pending_confirmation";
  chainProof: "verified" | "pending" | "unavailable" | "not_applicable";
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

export interface DemoStateResponse {
  groupId: string;
  members: { id: string; name: string; balanceUsd: string }[];
  messages: DemoMessage[];
  markets: {
    perps: { symbol: string; markUsd: string; changePct: number }[];
    events: { marketId: string; title: string; yesPriceCents: number; resolved: "yes" | "no" | null }[];
  };
  board: PublicBoardResponse;
  tab: DemoTabState;
}

export type DemoMarketMove =
  | { kind: "perp"; symbol: string; deltaPct: number }
  | { kind: "event"; marketId: string; resolve: "yes" | "no" };

/** A refused demo action: 400 bad input, 404 an unknown member, message or market, 409 already done. */
export class DemoError extends Error {
  readonly status: 400 | 404 | 409;

  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = "DemoError";
    this.status = status;
  }
}

/** Everything a group's public pages are read from: Bluff's database, or the demo sandbox's. */
export interface GroupSource {
  db: DatabaseSync;
  members: Pick<ChatMembers, "names" | "list" | "roster">;
  catalog: Pick<CatalogProvider, "forTime">;
  execution?: Pick<ExecutionStorage, "openPositions" | "run" | "steps" | "closedPositions">;
  social?: SocialStorage;
  receipts: Pick<ReceiptService, "get" | "byGroup"> & Partial<Pick<ReceiptService, "verify" | "storage">>;
  identities?: { member(app: ChatApp, handle: string): string | undefined };
  /** The source's clock; the demo sandbox keeps its own. */
  now?: () => number;
  /** Market reads that win over the catalog's quotes (the demo's resolved events). */
  markets?: () => ReadonlyMap<string, MarketState>;
  /** What the board calls the group. */
  groupLabel?: (groupId: string) => string;
  /** Every basket here is paper (the demo). */
  paperOnly?: boolean;
  /** Secret behind group-scoped opaque member IDs; falls back to a process-local key when omitted. */
  shareSecret?: string;
}

const nowOf = (source: GroupSource) => (source.now ?? Date.now)();

/** Process-local fallback HMAC key when a caller (such as /demo) does not inject shareSecret. */
const fallbackMemberSecret = randomBytes(32).toString("hex");

/** The /demo sandbox's synthetic group: its board is public, with no share key. */
export const demoGroupId = "demo-harbor-crew";

/** A real group's board key: 16 base64url characters of HMAC-SHA256 over the group ID. */
export function groupShareToken(groupId: string, secret: string): string {
  return createHmac("sha256", secret).update(`bluff:board:${groupId}`).digest("base64url").slice(0, 16);
}

/**
 * A member's group-scoped public ID: 16 lowercase hex characters of HMAC-SHA256 over the group ID
 * and the member's canonical person key. Stable across board standings and receipts in the same
 * group, distinct across groups, and never reversible to a handle or phone number without the secret.
 */
export function publicMemberId(groupId: string, personKey: string, secret: string): string {
  return createHmac("sha256", secret).update(`bluff:member:${groupId}\0${personKey}`).digest("hex").slice(0, 16);
}

const telegramSupergroupPattern = /^-100(\d{10,})$/;
const telegramMessageIdPattern = /^[1-9]\d{0,17}$/;

/**
 * A Telegram supergroup's `t.me/c/` deep link to an actual original message (including its forum
 * topic when present). Undefined for non-Telegram chats, basic groups, private chats, or missing /
 * non-numeric message IDs: never fabricates an invite, bot link, or token.
 */
export function telegramMessageUrl(
  app: ChatApp | undefined,
  groupId: string,
  messageId: string | null | undefined,
  topicId?: number | null,
): string | undefined {
  if (app !== "telegram" || !messageId || !telegramMessageIdPattern.test(messageId)) return undefined;
  const match = telegramSupergroupPattern.exec(groupId);
  if (!match) return undefined;
  const channelId = BigInt(match[1]!);
  if (channelId <= 0n) return undefined;
  const topic = topicId !== null && topicId !== undefined && Number.isSafeInteger(topicId) && topicId > 0
    ? `${topicId}/`
    : "";
  return `https://t.me/c/${channelId.toString()}/${topic}${messageId}`;
}

/** The short commitment-hash prefix a receipt's link carries (ReceiptStorage.get takes 12 or more). */
export const shortHash = (receipt: Pick<BeliefReceipt, "commitmentHash">) => receipt.commitmentHash.slice(0, 12);
const receiptPath = (receipt: Pick<BeliefReceipt, "commitmentHash">) => `/r/${shortHash(receipt)}`;
const receiptCardUrl = (receipt: Pick<BeliefReceipt, "commitmentHash">) => `/api/receipts/${shortHash(receipt)}/card.png`;
/** "a3f9c2...81d0", as the share cards print a hash. */
const displayHash = (hash: string) => `${hash.slice(0, 6)}...${hash.slice(-4)}`;

/**
 * Everyone on a group's record, by handle, in the order they got there: each one's first take in the group (its
 * belief) or first call or fade on one of its cards, whichever came first, by Bluff's clock, then by which was stored
 * first. Neither is ever deleted, so a place, once taken, holds.
 */
function recordOrder(db: DatabaseSync, groupId: string): string[] {
  return db.prepare(`
    SELECT handle FROM (
      SELECT memberId AS handle, MIN(createdAt) AS at, 0 AS kind, MIN(rowid) AS n FROM beliefs WHERE groupId = ? GROUP BY memberId
      UNION ALL
      SELECT c.handle, MIN(c.at), 1, MIN(c.rowid) FROM chat_calls c JOIN offers o ON o.id = c.offer_id WHERE o.groupId = ?
      GROUP BY c.handle
    ) ORDER BY at, kind, n
  `).all(groupId, groupId).map((row) => String(row.handle));
}

function publicPeople(
  source: Pick<GroupSource, "db" | "members" | "shareSecret">,
  group: Pick<GroupState, "app" | "groupId">,
): { name: (handle: string) => string; memberId: (handle: string) => string } {
  const { people, of } = source.members.roster(group.app, group.groupId, recordOrder(source.db, group.groupId));
  const shown = (name: string) => (isHandleFallback(name) ? "member" : cleanChatText(name).trim() || "member");
  // Every member's name is taken, and each number once it's given, so no label is ever two people's.
  const taken = new Set(people.map(({ name }) => shown(name)));
  const next = new Map<string, number>();
  /** The next number free after a name: "sam 2", or "sam 3" when someone is called "sam 2". */
  const numbered = (name: string) => {
    let n = next.get(name) ?? 2;
    while (taken.has(`${name} ${n}`)) n++;
    return { n, label: `${name} ${n}` };
  };
  const labels = new Map<string, string>();
  for (const person of people) {
    const name = shown(person.name);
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
  const secret = source.shareSecret ?? fallbackMemberSecret;
  return {
    name: (handle) => {
      const person = of(handle);
      const name = shown(person.name);
      // Anyone outside the group and off its record (no page has cause to name them) gets the next number free, unkept.
      return labels.get(person.key) ?? (taken.has(name) ? numbered(name).label : name);
    },
    memberId: (handle) => publicMemberId(group.groupId, group.app === "telegram" ? handle : of(handle).key, secret),
  };
}

/**
 * What the public pages call each member of a group, by either of their handles: the name the group knows them by,
 * never a handle or its digits ("member" when the digits are all the name there is). Members whose names read the
 * same are "sam", "sam 2", "sam 3", numbered in the order they went on the group's record (recordOrder; anyone not on
 * it comes after, in the order Bluff first saw them there), skipping a number another member's name already has, so
 * each keeps their label on every page, card and refresh. Every member's name on a page or card comes from here.
 */
export function publicNames(
  source: Pick<GroupSource, "db" | "members">, group: Pick<GroupState, "app" | "groupId">,
): (handle: string) => string {
  return publicPeople(source, group).name;
}

/**
 * Whether a receipt can be served at all: only a v2 or v3 one. A v1 receipt's member hash has only a fixed prefix, so
 * its other fields and its commitment would let a sweep of phone numbers find who said it; every public route treats it
 * as missing.
 */
const isPublicReceipt = (receipt: BeliefReceipt | undefined): receipt is BeliefReceipt =>
  receipt?.payload.version === 2 || receipt?.payload.version === 3;

const direction = (pnl: bigint): "up" | "down" | "flat" => {
  const shown = centsRounded(pnl);
  return shown > 0n ? "up" : shown < 0n ? "down" : "flat";
};

/** "+$1.42 (+14%)": a P&L and its share of what went in. */
function pnlLabel(pnl: bigint, spent: bigint): string {
  if (spent <= 0n) return signedMoney(pnl);
  const pct = Math.round(Number((pnl * 10_000n) / spent) / 100);
  return `${signedMoney(pnl)} (${pct > 0 ? "+" : ""}${pct}%)`;
}

const dateLabel = (at: number) => new Date(at).toLocaleDateString("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York",
}).toLowerCase();

const hitRateLabel = (pct: number | null) => (pct === null ? "no calls scored" : `${pct}% right`);

function stateOf(source: GroupSource, groupId: string, now = nowOf(source)): GroupState {
  return readGroupState({
    db: source.db, groupId, members: source.members, catalog: source.catalog.forTime(now), now, execution: source.execution,
    markets: source.markets?.(), identities: source.identities, social: source.social, receipts: source.receipts,
  });
}

/** A group Bluff has read, or one with receipts or frozen forecasts. Anything else, and every DM, is a 404. */
function knownGroup(source: GroupSource, groupId: string): boolean {
  if (isDmGroup(groupId)) return false;
  try {
    return groupApp(source.db, groupId) !== undefined
      || source.receipts.byGroup(groupId, 1).length > 0
      || (source.social?.forecastsForGroup(groupId).length ?? 0) > 0;
  } catch {
    return false;
  }
}

function formatVerdict(forecast: FrozenForecast, verdict?: ForecastVerdict): PublicForecastVerdict {
  if (verdict) {
    return {
      status: verdict.result === verdict.side ? "right" : "wrong",
      marketId: verdict.marketId,
      title: verdict.marketTitle,
      side: verdict.side,
      cutoffAt: verdict.cutoffAt,
      ruleVersion: verdict.ruleVersion,
      result: verdict.result,
      gradedAt: verdict.gradedAt,
    };
  }
  return {
    status: "pending",
    marketId: forecast.marketId,
    title: forecast.marketTitle,
    side: forecast.side,
    cutoffAt: forecast.cutoffAt,
    ruleVersion: forecast.ruleVersion,
  };
}

function receiptVerdict(source: GroupSource, receipt: BeliefReceipt): PublicForecastVerdict | undefined {
  const verdict = source.social?.verdict(receipt.beliefId);
  if (verdict) return formatVerdict(verdict, verdict);
  const forecast = source.social?.forecast(receipt.beliefId);
  if (forecast) return formatVerdict(forecast);
  if (receipt.payload.version === 3 && receipt.payload.forecast) {
    const terms = receipt.payload.forecast;
    return {
      status: "pending",
      marketId: terms.marketId,
      title: terms.marketTitle,
      side: terms.side,
      cutoffAt: terms.cutoffAt,
      ruleVersion: terms.ruleVersion,
    };
  }
  return undefined;
}

function messageTopic(db: DatabaseSync, groupId: string, messageId: string): number | undefined {
  try {
    const row = db.prepare("SELECT topicId FROM messages WHERE groupId = ? AND messageId = ?").get(groupId, messageId);
    return row && row.topicId !== null && row.topicId !== undefined ? Number(row.topicId) : undefined;
  } catch {
    return undefined;
  }
}

function receiptTelegramUrl(
  source: GroupSource,
  state: Pick<GroupState, "app" | "groupId">,
  receipt: BeliefReceipt,
): string | undefined {
  if (state.app !== "telegram") return undefined;
  const forecast = source.social?.forecast(receipt.beliefId);
  if (forecast) return telegramMessageUrl(state.app, state.groupId, forecast.messageId, forecast.topicId);
  try {
    const row = source.db.prepare(
      "SELECT json_extract(messageIds, '$[0]') AS messageId FROM beliefs WHERE id = ? AND groupId = ?",
    ).get(receipt.beliefId, state.groupId);
    const messageId = row && row.messageId !== null && row.messageId !== undefined ? String(row.messageId) : undefined;
    if (!messageId) return undefined;
    return telegramMessageUrl(state.app, state.groupId, messageId, messageTopic(source.db, state.groupId, messageId));
  } catch {
    return undefined;
  }
}

function boardTelegramUrl(source: GroupSource, state: GroupState): string | undefined {
  if (state.app !== "telegram" || !telegramSupergroupPattern.test(state.groupId)) return undefined;
  const forecasts = source.social?.forecastsForGroup(state.groupId) ?? [];
  for (let i = forecasts.length - 1; i >= 0; i -= 1) {
    const forecast = forecasts[i]!;
    const url = telegramMessageUrl(state.app, state.groupId, forecast.messageId, forecast.topicId);
    if (url) return url;
  }
  for (const receipt of state.receipts) {
    if (!isPublicReceipt(receipt)) continue;
    const url = receiptTelegramUrl(source, state, receipt);
    if (url) return url;
  }
  try {
    const rows = source.db.prepare(
      "SELECT messageId, topicId FROM messages WHERE groupId = ? ORDER BY at DESC, rowid DESC LIMIT 20",
    ).all(state.groupId);
    for (const row of rows) {
      const topicId = row.topicId === null || row.topicId === undefined ? undefined : Number(row.topicId);
      const url = telegramMessageUrl(state.app, state.groupId, String(row.messageId), topicId);
      if (url) return url;
    }
  } catch {
    // Minimal test DB without messages table: never fabricate a link.
  }
  return undefined;
}

/** Each leg that went in, with what went into it; the card's basket names its event legs. */
function legLabels(basket: Basket, legs: readonly LegSpend[]): { label: string; amountLabel: string }[] {
  return legs.map(({ market, side, spentMicros }) => {
    const event = basket.legs.find((leg) => leg.kind === "event" && leg.marketId === market);
    const label = event?.kind === "event" ? `${side} · ${clip(cleanChatText(event.title))}` : `${side} ${market.toLowerCase()}`;
    return { label, amountLabel: formatMoney(spentMicros) };
  });
}

type Trade = NonNullable<PublicReceiptResponse["trade"]>;
const allTalk: Trade = { status: "all_talk", legs: [], pnlLabel: null, pnlDirection: "flat" };

/** What the belief's own author put on its card: open, won, lost, closed at even, or nothing (all talk). */
function beliefTrade(source: GroupSource, state: GroupState, receipt: BeliefReceipt): Trade & { paper: boolean } {
  const { db } = source;
  const card = db.prepare("SELECT id FROM offers WHERE beliefId = ? AND instr(id, ':') = 0 LIMIT 1").get(receipt.beliefId);
  if (!card) return { ...allTalk, paper: Boolean(source.paperOnly) };
  const cardId = String(card.id);
  const author = (state.app && source.identities?.member(state.app, receipt.memberId)) || receipt.memberId;
  const onCard = (offerId: string) => (parentOffer(db, offerId) ?? offerId) === cardId && !isFadeOffer(offerId);
  const open: OpenPosition | undefined = state.openHoldings.find((position) => position.handle === author && onCard(position.offerId));
  if (open) {
    const value = open.valueMicros ?? open.spentMicros;
    const pnl = value - open.spentMicros;
    const resolved = knownResolutions(db, source.markets?.());
    const settled = open.basket.legs.every((leg) => leg.kind === "event" && resolved.has(leg.marketId));
    const basket = readBasket(db, open.offerId) ?? open.basket;
    return {
      status: settled ? (pnl > 0n ? "won" : pnl < 0n ? "lost" : "closed") : "open",
      legs: legLabels(basket, open.legs.map(legSpend)), pnlLabel: pnlLabel(pnl, open.spentMicros), pnlDirection: direction(pnl),
      paper: open.mode === "paper",
    };
  }
  const closed = state.trades.filter((trade) => trade.closed && trade.handle === author && onCard(trade.offerId)).at(-1);
  if (!closed) return { ...allTalk, paper: Boolean(source.paperOnly) };
  const pnl = closed.currentOrProceedsMicros - closed.spentMicros;
  const basket = readBasket(db, closed.offerId);
  return {
    status: centsRounded(pnl) > 0n ? "won" : centsRounded(pnl) < 0n ? "lost" : "closed",
    legs: basket ? legLabels(basket, closed.legs ?? []) : [], pnlLabel: pnlLabel(pnl, closed.spentMicros), pnlDirection: direction(pnl),
    paper: Boolean(source.paperOnly) || (closed.paper ?? !source.execution?.closedPositions().some((position) => position.handle === author)),
  };
}

/** The receipt as /r/:id shows it. Undefined when there's no such receipt, or it's a v1 one. */
export async function buildReceipt(source: GroupSource, idOrHash: string): Promise<PublicReceiptResponse | undefined> {
  const receipt = source.receipts.get(idOrHash);
  if (!isPublicReceipt(receipt)) return undefined;
  const state = stateOf(source, receipt.groupId);
  const people = publicPeople(source, state);
  const hash = commitmentHash(receipt.payload);
  const hashValid = hash === receipt.commitmentHash && formatMemo(receipt.payload, hash) === receipt.memoText;
  let onChainVerified: boolean | null = null;
  if (receipt.status === "stamped" && source.receipts.verify) {
    const verified = await source.receipts.verify(receipt.beliefId).catch(() => undefined);
    if (verified?.found && !("reason" in verified.onChain && verified.onChain.reason === "rpc_unavailable")) {
      onChainVerified = verified.onChain.ok;
    }
  }
  const trade = beliefTrade(source, state, receipt);
  const verdict = receiptVerdict(source, receipt);
  const telegramUrl = receiptTelegramUrl(source, state, receipt);
  return {
    beliefId: receipt.beliefId,
    groupId: isDmGroup(receipt.groupId) ? "dm" : receipt.groupId,
    memberId: people.memberId(receipt.memberId),
    memberName: people.name(receipt.memberId),
    quote: receipt.quote,
    kind: receipt.kind,
    subject: receipt.subject,
    direction: receipt.direction,
    claim: receipt.claim,
    stance: receipt.stance,
    horizon: receipt.horizon,
    confidence: receipt.confidence,
    beliefAt: receipt.beliefAt,
    commitmentHash: receipt.commitmentHash,
    memoText: receipt.memoText,
    status: receipt.status,
    signature: receipt.signature,
    signerAddress: receipt.signerAddress,
    explorerUrl: receipt.explorerUrl,
    stampedAt: receipt.stampedAt,
    hashValid,
    onChainVerified,
    canonicalPayloadJson: receipt.payload.version === 2 || receipt.payload.version === 3 ? canonicalJson(receipt.payload) : null,
    cardPngUrl: receiptCardUrl(receipt),
    ...(verdict !== undefined && { verdict }),
    ...(telegramUrl !== undefined && { telegramUrl }),
    trade,
  };
}

export function buildReceiptCard(source: GroupSource, idOrHash: string): ReceiptCardData | undefined {
  const receipt = source.receipts.get(idOrHash);
  if (!isPublicReceipt(receipt)) return undefined;
  const state = stateOf(source, receipt.groupId);
  const trade = beliefTrade(source, state, receipt);
  const verdict = receiptVerdict(source, receipt);
  return {
    memberName: publicNames(source, state)(receipt.memberId),
    quote: receipt.quote,
    timestampLabel: dateLabel(receipt.beliefAt),
    status: trade.status,
    legs: trade.legs,
    pnlLabel: trade.status === "open" || trade.status === "all_talk" ? null : trade.pnlLabel,
    pnlDirection: trade.pnlDirection,
    receiptHash: displayHash(receipt.commitmentHash),
    onChainSignature: receipt.status === "stamped" ? receipt.signature : null,
    paperMode: trade.paper,
    ...(verdict !== undefined && { verdict }),
  };
}

/** A rivalry as a page shows it, each side named by `name` (publicNames). */
export function publicRivalry(rivalry: Rivalry, name: (handle: string) => string): PublicBoardResponse["rivalries"][number] {
  const side = (participants: typeof rivalry.callers) => participants.map((participant) => ({
    name: name(participant.handle),
    amountLabel: formatMoney(participant.amountMicros),
    pnlLabel: signedMoney(participant.pnlMicros),
  }));
  return {
    offerId: rivalry.offerId,
    quote: rivalry.quote,
    subject: rivalry.subject,
    leader: rivalry.leader,
    settled: rivalry.settled,
    cardPngUrl: `/api/rivalries/${encodeURIComponent(rivalry.offerId)}/card.png`,
    callers: side(rivalry.callers),
    faders: side(rivalry.faders),
  };
}

/** The board as /g/:groupId shows it. Undefined for a group Bluff doesn't know. */
export function buildBoard(source: GroupSource, groupId: string, profileId?: string): PublicBoardResponse | undefined {
  if (!knownGroup(source, groupId)) return undefined;
  const now = nowOf(source);
  const state = stateOf(source, groupId, now);
  const people = publicPeople(source, state);
  const { name, memberId } = people;
  const telegramUrl = boardTelegramUrl(source, state);
  const receiptStore = source.receipts.storage;
  const receipts = profileId === undefined ? state.receipts : receiptStore
    ? receiptStore.authorsInGroup(groupId).filter((author) => memberId(author) === profileId)
      .flatMap((author) => receiptStore.byGroupAuthor(groupId, author))
      .sort((a, b) => b.createdAt - a.createdAt || a.beliefId.localeCompare(b.beliefId)).slice(0, 50)
    : state.receipts.filter((receipt) => memberId(receipt.memberId) === profileId);
  const modes = new Map<string, "live" | "paper" | "mixed">();
  for (const trade of state.trades) {
    const mode = trade.paper ? "paper" : "live";
    const previous = modes.get(trade.handle);
    modes.set(trade.handle, previous && previous !== mode ? "mixed" : mode);
  }
  return {
    groupId,
    groupLabel: source.groupLabel?.(groupId) ?? "group chat",
    updatedAt: now,
    cardPngUrl: `/api/groups/${encodeURIComponent(groupId)}/card.png`,
    standings: state.standings.map((row) => ({
      memberId: memberId(row.handle),
      name: name(row.handle),
      wins: row.wins,
      losses: row.losses,
      accuracyPct: row.accuracyPct,
      streak: row.streak,
    })),
    ...(telegramUrl !== undefined && { telegramUrl }),
    leaderboard: state.leaderboard.filter((row) => row.totalVolumeMicros > 0n).map((row) => ({
      name: name(row.handle),
      mode: modes.get(row.handle),
      pnlLabel: signedMoney(row.totalPnlMicros),
      pnlDirection: direction(row.totalPnlMicros),
      volumeLabel: formatMoney(row.totalVolumeMicros),
      openCount: row.openCount,
      closedCount: row.closedCount,
      hitRatePct: row.hitRatePct,
      beliefsLogged: row.beliefsLogged,
    })),
    allTalk: state.allTalk.map((row) => ({
      name: name(row.handle),
      beliefsLogged: row.beliefsLogged,
      hitRatePct: row.hitRatePct,
      latestQuote: row.latestQuote,
      latestAt: row.latestAt,
    })),
    rivalries: state.rivalries.map((rivalry) => publicRivalry(rivalry, name)),
    receipts: receipts.filter(isPublicReceipt).map((receipt) => {
      const verdict = receiptVerdict(source, receipt);
      return {
        beliefId: receipt.beliefId,
        shortHash: shortHash(receipt),
        memberId: memberId(receipt.memberId),
        memberName: name(receipt.memberId),
        quote: receipt.quote,
        status: receipt.status,
        explorerUrl: receipt.explorerUrl,
        beliefAt: receipt.beliefAt,
        url: receiptPath(receipt),
        ...(verdict !== undefined && { verdict }),
      };
    }),
  };
}

export function buildBoardCard(source: GroupSource, groupId: string): BoardCardData | undefined {
  const board = buildBoard(source, groupId);
  if (!board) return undefined;
  return {
    groupLabel: board.groupLabel,
    dateLabel: dateLabel(board.updatedAt),
    standings: board.standings,
    topCallers: board.leaderboard.slice(0, 5).map((row, index) => ({
      rank: index + 1, name: row.name, pnlLabel: row.pnlLabel, hitRateLabel: hitRateLabel(row.hitRatePct),
    })),
    allTalk: board.allTalk.slice(0, 4).map((row) => ({
      name: row.name, takesCount: row.beliefsLogged, hitRateLabel: hitRateLabel(row.hitRatePct),
    })),
  };
}

/** The group a card's offer is in, or undefined when this source has no such card. */
export function offerGroup(source: GroupSource, offerId: string): string | undefined {
  try {
    const row = source.db.prepare("SELECT groupId FROM offers WHERE id = ? AND instr(id, ':') = 0").get(offerId);
    return row ? String(row.groupId) : undefined;
  } catch {
    return undefined;
  }
}

export function buildRivalryCard(source: GroupSource, offerId: string): RivalryCardData | undefined {
  const groupId = offerGroup(source, offerId);
  if (groupId === undefined) return undefined;
  const board = buildBoard(source, groupId);
  const rivalry = board?.rivalries.find((candidate) => candidate.offerId === offerId);
  if (!rivalry) return undefined;
  const belief = source.db.prepare("SELECT beliefId FROM offers WHERE id = ?").get(offerId);
  const found = belief ? source.receipts.get(String(belief.beliefId)) : undefined;
  const receipt = isPublicReceipt(found) ? found : undefined;
  const lead = rivalry.leader === "tied" ? "dead even" : rivalry.settled ? `${rivalry.leader} won` : `${rivalry.leader} ahead`;
  return {
    quote: rivalry.quote,
    subject: rivalry.subject,
    callers: rivalry.callers,
    faders: rivalry.faders,
    statusLabel: `${rivalry.settled ? "settled" : "live"} · ${lead}`,
    receiptHash: receipt ? displayHash(receipt.commitmentHash) : null,
    onChainSignature: receipt?.status === "stamped" ? receipt.signature : null,
  };
}

// --- HTTP ---------------------------------------------------------------------------------------

export type PublicApi = (request: IncomingMessage, response: ServerResponse, path: string) => Promise<void>;

/** The /api/ paths this API answers: these prefixes, and /api/takes itself. */
export const publicApiPrefixes = [
  "/api/receipts/", "/api/groups/", "/api/rivalries/", "/api/demo/", "/api/takes", "/api/markets/", "/api/wallet/", "/api/portfolio/",
] as const;

const memberId = z.string().min(1).max(32);
const messageBody = z.object({ memberId, text: z.string().trim().min(1).max(280), replyTo: z.string().min(1).max(128).optional() }).strict();
const reactionBody = z.object({ memberId, messageId: z.string().min(1).max(128), emoji: z.string().min(1).max(16) }).strict();
const marketBody: z.ZodType<DemoMarketMove> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("perp"), symbol: z.string().min(1).max(16), deltaPct: z.number().finite().min(-90).max(300) }).strict(),
  z.object({ kind: z.literal("event"), marketId: z.string().min(1).max(64), resolve: z.enum(["yes", "no"]) }).strict(),
]);
const actBody = z.object({
  side: z.enum(["call", "fade"]), amountUsd: z.number(), dropLeg: z.enum(["perp", "event"]).optional(),
}).strict();
const verifyBody = z.object({
  side: z.enum(["call", "fade"]), amountUsd: z.number(), dropLeg: z.enum(["perp", "event"]).optional(),
  walletAddress: z.string().min(1).max(64).optional(),
}).strict();
const payBody = z.object({ settlementId: z.string().min(1).max(128) }).strict();
const demoActions = new Set(["reset", "message", "react", "market", "pay"]);
/** Solana RPC reads a minute, across everyone: the RPC's quota is Bluff's own. */
const rpcReadsPerMinute = 60;

export interface PublicApiDeps extends GroupSource {
  /** The /demo sandboxes, one per viewer; without them the /api/demo/ routes are 404. */
  demo?: DemoSessionPool;
  /** The Take Studio and Live Arena (/api/takes); without it those routes are 404. */
  takes?: TakeStudio;
  /** The key behind real groups' board links (groupShareToken). */
  shareSecret: string;
  /** What /api/markets/live lists: the live venues while fresh, else the demo's; without it that route is 404. */
  liveMarkets?: () => { catalog: Catalog; source: LiveMarketsResponse["source"] } | undefined;
  /** The Solana RPC wallet reads go through (SOLANA_RPC_URL); public mainnet without one. */
  rpcUrl?: string | null;
  /** The RPC's fetch; a test's stand-in. */
  rpcFetch?: typeof fetch;
  logger?: Pick<Console, "warn">;
}

/** A demo sandbox to read from: the caller's own, else the showcase. Never another visitor's. */
export async function demoReadSandbox(demo: DemoSessionPool | undefined, request: IncomingMessage): Promise<DemoSandbox | undefined> {
  if (!demo) return undefined;
  return demo.find(sessionOf(request)) ?? await demo.showcase();
}

export function createPublicApi({
  demo, takes, shareSecret, liveMarkets, rpcUrl, rpcFetch = fetch, logger = console, ...restSource
}: PublicApiDeps): PublicApi {
  const source: GroupSource = { ...restSource, shareSecret };
  const rpc = rpcUrl?.trim() || publicRpcUrl;
  const rpcReads: number[] = [];
  /** Whether another RPC read fits in this minute's budget; counts it when it does. */
  function rpcBudget(): boolean {
    const at = Date.now();
    while (rpcReads.length && rpcReads[0]! <= at - 60_000) rpcReads.shift();
    if (rpcReads.length >= rpcReadsPerMinute) return false;
    rpcReads.push(at);
    return true;
  }

  /** Whether `key` is the group's share key, compared in constant time. */
  function keyFits(groupId: string, key: string | null): boolean {
    if (!key) return false;
    const expected = Buffer.from(groupShareToken(groupId, shareSecret));
    const given = Buffer.from(key);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  /** A real group's board, only with its key; its card link carries the key on. */
  function realBoard(groupId: string, key: string | null, memberId?: string): PublicBoardResponse | undefined {
    if (!keyFits(groupId, key)) return undefined;
    const board = buildBoard(source, groupId, memberId);
    return board && { ...board, cardPngUrl: `${board.cardPngUrl}?k=${encodeURIComponent(key!)}` };
  }

  async function demoRoute(request: IncomingMessage, response: ServerResponse, action: string): Promise<void> {
    if (!demo) return fail(response, 404);
    const read = request.method === "GET" && action === "state";
    if (!read && !(request.method === "POST" && demoActions.has(action))) return fail(response, 404);
    const { sessionId, sandbox, created } = await demo.acquire(sessionOf(request));
    if (created) keepSession(response, sessionId);
    if (read) return json(response, 200, sandbox.state());
    let next: DemoStateResponse;
    if (action === "reset") {
      await readJson(request);
      next = await sandbox.reset();
    } else {
      const body = await readJson(request);
      if (body === undefined) return fail(response, 400);
      if (action === "message") {
        const input = messageBody.safeParse(body);
        if (!input.success) return fail(response, 400);
        next = await sandbox.sendMessage(input.data.memberId, input.data.text, input.data.replyTo);
      } else if (action === "react") {
        const input = reactionBody.safeParse(body);
        if (!input.success) return fail(response, 400);
        next = await sandbox.sendReaction(input.data.memberId, input.data.messageId, input.data.emoji);
      } else if (action === "pay") {
        const input = payBody.safeParse(body);
        if (!input.success) return fail(response, 400);
        next = await sandbox.paySettlement(input.data.settlementId);
      } else {
        const input = marketBody.safeParse(body);
        if (!input.success) return fail(response, 400);
        next = await sandbox.moveMarket(input.data);
      }
    }
    json(response, 200, next);
  }

  /**
   * /api/takes: POST a take, GET the arena, GET one, POST /:id/act to call or fade it in the visitor's own demo
   * session, GET /:id/card.png. A signed-in member's money only moves from their group chat, so act is demo-only.
   */
  async function takesRoute(request: IncomingMessage, response: ServerResponse, rest: readonly string[]): Promise<void> {
    if (!takes) return fail(response, 404);
    const head = request.method === "HEAD";
    const get = request.method === "GET" || head;
    if (rest.length === 0) {
      if (get) return json(response, 200, await takes.list());
      if (request.method !== "POST") return fail(response, 404);
      const input = takeBody.safeParse(await readJson(request));
      if (!input.success) return fail(response, 400, "a take is 3 to 280 characters, or a link to a post on x.");
      try {
        return json(response, 201, await takes.submit(input.data));
      } catch (error) {
        if (error instanceof TakeLimitError || error instanceof PostReadError) {
          return fail(response, error instanceof TakeLimitError ? 429 : error.status, error.message);
        }
        throw error;
      }
    }
    const id = segment(rest[0]);
    if (id === undefined || rest.length > 2) return fail(response, 404);
    const take = takes.get(id);
    if (!take) return fail(response, 404);
    if (rest.length === 1) return get ? json(response, 200, take) : fail(response, 404);
    if (rest[1] === "card.png" && get) return png(response, renderTakeCardPng(takes.cardData(id)!), head);
    if (rest[1] === "verify" && request.method === "POST") {
      const input = verifyBody.safeParse(await readJson(request));
      const amount = input.success ? amountMicros(input.data.amountUsd) : undefined;
      if (!input.success || amount === undefined) return fail(response, 400, "say an amount, like 20.");
      const { side, dropLeg, walletAddress } = input.data;
      if (side === "fade" && dropLeg) return fail(response, 400, "a fade takes the whole card.");
      if (walletAddress !== undefined && !isSolanaAddress(walletAddress)) return fail(response, 400, "that's not a solana address.");
      let walletUsdcMicros: bigint | null | undefined;
      if (walletAddress !== undefined) {
        walletUsdcMicros = rpcBudget() ? await usdcBaseUnits(rpcFetch, rpc, walletAddress).catch(() => null) : null;
      }
      try {
        const verified = await takes.verify(take, { side, amountMicros: amount, dropLeg, walletUsdcMicros });
        return verified ? json(response, 200, verified) : fail(response, 409, "this take has no basket to call.");
      } catch (error) {
        if (error instanceof GuardPlanError) return fail(response, 409, error.message);
        throw error;
      }
    }
    if (!demo || rest[1] !== "act" || request.method !== "POST") return fail(response, 404);
    const input = actBody.safeParse(await readJson(request));
    const amount = input.success ? amountMicros(input.data.amountUsd) : undefined;
    if (!input.success || amount === undefined) return fail(response, 400, "say an amount, like 20.");
    if (bearerOf(request)) return fail(response, 409, "call it from your group chat: that's where your money moves.");
    const { sessionId, sandbox, created } = await demo.acquire(sessionOf(request));
    if (created) keepSession(response, sessionId);
    const offerId = await sandbox.importTake({ id: take.id, quote: take.quote, authorName: take.authorName });
    if (!offerId) return fail(response, 409, "the demo has no basket for this one.");
    const acted = await sandbox.act({ offerId, side: input.data.side, amountMicros: amount, dropLeg: input.data.dropLeg });
    takes.count(take.id, input.data.side);
    json(response, 200, { takeId: take.id, ...acted } satisfies PublicTakeActResponse);
  }

  /**
   * POST /api/portfolio/build {belief, amountUsd?}: a researched portfolio for the belief, kept as a take (the take's
   * legs, least call, payoff and receipt are the portfolio basket's), previewed at amountUsd when that's at least the
   * least call.
   */
  async function portfolioRoute(request: IncomingMessage, response: ServerResponse, action: string | undefined): Promise<void> {
    if (!takes || action !== "build" || request.method !== "POST") return fail(response, 404);
    const input = portfolioBody.safeParse(await readJson(request));
    if (!input.success) return fail(response, 400, "a belief is 3 to 280 characters.");
    const amount = input.data.amountUsd === undefined ? undefined : amountMicros(input.data.amountUsd);
    if (input.data.amountUsd !== undefined && amount === undefined) return fail(response, 400, "say an amount, like 20.");
    try {
      return json(response, 201, await takes.buildPortfolio({ belief: input.data.belief, amountMicros: amount }));
    } catch (error) {
      if (error instanceof TakeLimitError) return fail(response, 429, error.message);
      throw error;
    }
  }

  /** GET /api/wallet/balance?address=: a Solana wallet's SOL and USDC, read-only. */
  async function walletRoute(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const address = new URL(request.url ?? "/", "http://localhost").searchParams.get("address")?.trim() ?? "";
    if (!isSolanaAddress(address)) return fail(response, 400, "that's not a solana address.");
    if (!rpcBudget()) return fail(response, 429, "too many wallet reads right now. try again in a minute.");
    try {
      return json(response, 200, await readWalletBalance(address, rpc, rpcFetch));
    } catch (error) {
      if (error instanceof RpcReadError) return fail(response, 502, "couldn't reach solana right now.");
      throw error;
    }
  }

  return async (request, response, path) => {
    try {
      const parts = path.split("/").slice(2);
      const [area, rawId, leaf, ...rest] = parts;
      // Read and preview routes answer any origin (the browser extension on x.com); act keeps its demo cookie same-site.
      const open = area === "markets" || area === "wallet" || area === "portfolio" || (area === "takes" && leaf !== "act");
      if (open) allowCors(response);
      if (request.method === "OPTIONS") {
        if (!open) return fail(response, 404);
        response.writeHead(204, {
          "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "600",
        }).end();
        return;
      }
      if (area === "takes") return await takesRoute(request, response, parts.slice(1).filter(Boolean));
      if (area === "portfolio") return parts.length === 2 ? await portfolioRoute(request, response, rawId) : fail(response, 404);
      if (area === "markets" || area === "wallet") {
        if (request.method !== "GET" || parts.length !== 2) return fail(response, 404);
        if (area === "wallet") return rawId === "balance" ? await walletRoute(request, response) : fail(response, 404);
        if (rawId !== "live" || !liveMarkets) return fail(response, 404);
        const venues = liveMarkets();
        if (!venues) return fail(response, 503, "market prices are unavailable right now.");
        const markets = buildLiveMarkets(venues.catalog, venues.source, Date.now());
        if (markets.featuredPerps.length === 0 && markets.featuredEvents.length === 0) {
          return fail(response, 503, "market prices are unavailable right now.");
        }
        return json(response, 200, markets);
      }
      if (area === "demo") {
        if (parts.length === 2) return await demoRoute(request, response, rawId ?? "");
        if (request.method === "GET" && parts.length === 4 && rawId === "settlements" && rest[0] === "verify") {
          if (!demo) return fail(response, 404);
          const settlementId = segment(leaf);
          if (settlementId === undefined) return fail(response, 404);
          const sandbox = demo.find(sessionOf(request));
          if (!sandbox) return fail(response, 404);
          const verified = await sandbox.verifySettlement(settlementId);
          return verified ? json(response, 200, verified) : fail(response, 404);
        }
        return fail(response, 404);
      }
      const head = request.method === "HEAD";
      if (request.method !== "GET" && !head) return fail(response, 404);
      const id = segment(rawId);
      if (id === undefined || rest.length) return fail(response, 404);
      const query = new URL(request.url ?? "/", "http://localhost").searchParams;
      const key = query.get("k");
      const isDemoGroup = demo !== undefined && id === demoGroupId;
      if (area === "receipts" && leaf === undefined) {
        const found = (await buildReceipt(source, id)) ?? await (await demoReadSandbox(demo, request))?.receipt(id);
        return found ? json(response, 200, found) : fail(response, 404);
      }
      if (area === "receipts" && leaf === "card.png") {
        const data = buildReceiptCard(source, id) ?? (await demoReadSandbox(demo, request))?.receiptCardData(id);
        return data ? png(response, renderReceiptCardPng(data), head) : fail(response, 404);
      }
      if (area === "groups" && leaf === "board") {
        const member = query.get("member") ?? undefined;
        if (member !== undefined && !/^[0-9a-f]{16}$/.test(member)) return fail(response, 404);
        const found = isDemoGroup ? (await demoReadSandbox(demo, request))?.board(member) : realBoard(id, key, member);
        return found ? json(response, 200, found) : fail(response, 404);
      }
      if (area === "groups" && leaf === "card.png") {
        const data = isDemoGroup
          ? (await demoReadSandbox(demo, request))?.boardCardData()
          : keyFits(id, key) ? buildBoardCard(source, id) : undefined;
        return data ? png(response, renderBoardCardPng(data), head) : fail(response, 404);
      }
      if (area === "rivalries" && leaf === "card.png") {
        const data = buildRivalryCard(source, id) ?? (await demoReadSandbox(demo, request))?.rivalryCardData(id);
        return data ? png(response, renderRivalryCardPng(data), head) : fail(response, 404);
      }
      return fail(response, 404);
    } catch (error) {
      if (error instanceof DemoError) return fail(response, error.status, error.message);
      logger.warn("public API request failed");
      if (!response.headersSent && !response.destroyed) json(response, 500, { error: "something broke" });
    }
  };
}
