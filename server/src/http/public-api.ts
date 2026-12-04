// The public pages' API: a stamped belief receipt (/r/:id), a group's board (/g/:groupId), their
// share cards as PNGs, and the /demo sandbox. Anyone with a link can read these, so nothing here
// ever carries a phone number or a raw member ID: members appear by display name and, where a page
// needs a stable key, by a hash of their handle. A receipt's payload is shown only for a v2 receipt,
// whose group and member hashes are salted with a salt that never leaves Bluff.
//
// A real group's board is a capability: its link carries `?k=`, an HMAC of the group ID under
// BLUFF_SHARE_SECRET, and without it the board and its card are a 404, so group IDs can't be walked.
// The demo group's board needs no key.
//
// Every figure comes from the same code the chat answers from (readGroupState), so a number on a
// page is the number Bluff says in the group. The shapes are web/src/public-api.ts, verbatim.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Basket } from "../basket/index.ts";
import { cleanChatText } from "../basket/render.ts";
import type { CatalogProvider } from "../bot/catalog.ts";
import { groupApp, knownResolutions, readGroupState } from "../bot/group-state.ts";
import type { GroupState, OpenPosition } from "../bot/group-state.ts";
import { isFadeOffer, parentOffer, readBasket } from "../bot/storage.ts";
import { renderBoardCardPng, renderReceiptCardPng, renderRivalryCardPng } from "../cards/index.ts";
import type { BoardCardData, ReceiptCardData, RivalryCardData } from "../cards/index.ts";
import type { ExecutionStorage } from "../execution/storage.ts";
import { wagerListLine } from "../loser-pays/index.ts";
import type { LoserPaysStorage, LoserPaysWager } from "../loser-pays/index.ts";
import { canonicalJson, commitmentHash, formatMemo } from "../receipts/index.ts";
import type { BeliefReceipt, ReceiptService } from "../receipts/index.ts";
import { centsRounded, clip, signedMoney } from "../social/voice.ts";
import type { LegSpend, SocialStorage } from "../social/index.ts";
import type { MemberRecord } from "../bills/types.ts";
import { legSpend } from "../tracking/holdings.ts";
import type { MarketState } from "../tracking/value.ts";
import { formatMoney } from "../basket/money.ts";
import type { ChatApp } from "../wallets/identities.ts";
import type { DemoSandbox, DemoSessionPool } from "./demo-sandbox.ts";

// The JSON contract, copied verbatim from web/src/public-api.ts (the web app's client): change both together.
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
    handleHash: string;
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
    handleHash: string;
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
  wagers: {
    id: string;
    description: string;
    amountLabel: string;
    summary: string;
    status: "proposed" | "active" | "settled" | "cancelled";
    winnerName: string | null;
    loserName: string | null;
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
  members: { name(handle: string, fallback: string): string; list?(groupId: string): readonly { handle: string; name: string }[] };
  catalog: Pick<CatalogProvider, "forTime">;
  execution?: Pick<ExecutionStorage, "openPositions" | "run" | "steps" | "closedPositions">;
  social?: SocialStorage;
  receipts: Pick<ReceiptService, "get" | "byGroup"> & Partial<Pick<ReceiptService, "verify">>;
  loserPays?: LoserPaysStorage;
  identities?: { member(app: ChatApp, handle: string): string | undefined };
  /** The source's clock; the demo sandbox keeps its own. */
  now?: () => number;
  /** Market reads that win over the catalog's quotes (the demo's resolved events). */
  markets?: () => ReadonlyMap<string, MarketState>;
  /** What the board calls the group. */
  groupLabel?: (groupId: string) => string;
  /** Every basket here is paper (the demo). */
  paperOnly?: boolean;
}

const nowOf = (source: GroupSource) => (source.now ?? Date.now)();

/** The /demo sandbox's synthetic group: its board is public, with no share key. */
export const demoGroupId = "demo-harbor-crew";

/** A real group's board key: 16 base64url characters of HMAC-SHA256 over the group ID. */
export function groupShareToken(groupId: string, secret: string): string {
  return createHmac("sha256", secret).update(`bluff:board:${groupId}`).digest("base64url").slice(0, 16);
}

/** A stable public key for a member that never reveals their handle. */
export function handleHash(handle: string): string {
  return createHash("sha256").update(`bluff:member:${handle}`).digest("hex").slice(0, 16);
}

/** The short commitment-hash prefix a receipt's link carries (ReceiptStorage.get takes 12 or more). */
export const shortHash = (receipt: Pick<BeliefReceipt, "commitmentHash">) => receipt.commitmentHash.slice(0, 12);
const receiptPath = (receipt: Pick<BeliefReceipt, "commitmentHash">) => `/r/${shortHash(receipt)}`;
const receiptCardUrl = (receipt: Pick<BeliefReceipt, "commitmentHash">) => `/api/receipts/${shortHash(receipt)}/card.png`;
/** "a3f9c2...81d0", as the share cards print a hash. */
const displayHash = (hash: string) => `${hash.slice(0, 6)}...${hash.slice(-4)}`;

/** A member's display name, never their handle: the chat's own name for them, else "member". */
function publicName(source: GroupSource, handle: string): string {
  return cleanChatText(source.members.name(handle, "")).trim() || "member";
}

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
    loserPays: source.loserPays,
  });
}

/** A group Bluff has read, or one with receipts. Anything else is a 404. */
function knownGroup(source: GroupSource, groupId: string): boolean {
  try {
    return groupApp(source.db, groupId) !== undefined || source.receipts.byGroup(groupId, 1).length > 0;
  } catch {
    return false;
  }
}

/** The group's wagers, newest first: in play, settled and called off. */
function groupWagers(source: GroupSource, app: ChatApp | undefined, groupId: string): LoserPaysWager[] {
  const { loserPays } = source;
  if (!loserPays || !app) return [];
  return source.db.prepare("SELECT id FROM loser_pays_wagers WHERE app = ? AND groupId = ? ORDER BY rowid DESC LIMIT 20")
    .all(app, groupId).flatMap((row) => loserPays.get(String(row.id)) ?? []);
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
    paper: Boolean(source.paperOnly) || !source.execution?.closedPositions().some((position) => position.handle === author),
  };
}

/** The receipt as /r/:id shows it. Undefined when there's no such receipt. */
export async function buildReceipt(source: GroupSource, idOrHash: string): Promise<PublicReceiptResponse | undefined> {
  const receipt = source.receipts.get(idOrHash);
  if (!receipt) return undefined;
  const state = stateOf(source, receipt.groupId);
  const hash = commitmentHash(receipt.payload);
  const hashValid = hash === receipt.commitmentHash && formatMemo(receipt.payload, hash) === receipt.memoText;
  let onChainVerified: boolean | null = null;
  if (receipt.status === "stamped" && source.receipts.verify) {
    const verified = await source.receipts.verify(receipt.beliefId).catch(() => undefined);
    if (verified?.found && !("reason" in verified.onChain && verified.onChain.reason === "rpc_unavailable")) {
      onChainVerified = verified.onChain.ok;
    }
  }
  const { paper: _paper, ...trade } = beliefTrade(source, state, receipt);
  return {
    beliefId: receipt.beliefId,
    groupId: receipt.groupId,
    memberName: publicName(source, (state.app && source.identities?.member(state.app, receipt.memberId)) || receipt.memberId),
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
    canonicalPayloadJson: receipt.payload.version === 2 ? canonicalJson(receipt.payload) : null,
    cardPngUrl: receiptCardUrl(receipt),
    trade,
  };
}

export function buildReceiptCard(source: GroupSource, idOrHash: string): ReceiptCardData | undefined {
  const receipt = source.receipts.get(idOrHash);
  if (!receipt) return undefined;
  const state = stateOf(source, receipt.groupId);
  const trade = beliefTrade(source, state, receipt);
  return {
    memberName: publicName(source, (state.app && source.identities?.member(state.app, receipt.memberId)) || receipt.memberId),
    quote: receipt.quote,
    timestampLabel: dateLabel(receipt.beliefAt),
    status: trade.status,
    legs: trade.legs,
    pnlLabel: trade.status === "open" || trade.status === "all_talk" ? null : trade.pnlLabel,
    pnlDirection: trade.pnlDirection,
    receiptHash: displayHash(receipt.commitmentHash),
    onChainSignature: receipt.status === "stamped" ? receipt.signature : null,
    paperMode: trade.paper,
  };
}

/** The board as /g/:groupId shows it. Undefined for a group Bluff doesn't know. */
export function buildBoard(source: GroupSource, groupId: string): PublicBoardResponse | undefined {
  if (!knownGroup(source, groupId)) return undefined;
  const now = nowOf(source);
  const state = stateOf(source, groupId, now);
  const name = (handle: string) => publicName(source, handle);
  const wagers = groupWagers(source, state.app, groupId);
  return {
    groupId,
    groupLabel: source.groupLabel?.(groupId) ?? "group chat",
    updatedAt: now,
    cardPngUrl: `/api/groups/${encodeURIComponent(groupId)}/card.png`,
    leaderboard: state.leaderboard.filter((row) => row.totalVolumeMicros > 0n).map((row) => ({
      handleHash: handleHash(row.handle),
      name: name(row.handle),
      pnlLabel: signedMoney(row.totalPnlMicros),
      pnlDirection: direction(row.totalPnlMicros),
      volumeLabel: formatMoney(row.totalVolumeMicros),
      openCount: row.openCount,
      closedCount: row.closedCount,
      hitRatePct: row.hitRatePct,
      beliefsLogged: row.beliefsLogged,
    })),
    allTalk: state.allTalk.map((row) => ({
      handleHash: handleHash(row.handle),
      name: name(row.handle),
      beliefsLogged: row.beliefsLogged,
      hitRatePct: row.hitRatePct,
      latestQuote: row.latestQuote,
      latestAt: row.latestAt,
    })),
    rivalries: state.rivalries.map((rivalry) => {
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
    }),
    wagers: wagers.map((wager) => ({
      id: wager.id,
      description: wager.description ?? "bet",
      amountLabel: formatMoney(wager.amount),
      summary: wagerListLine([wager], new Map([wager.proposerHandle, wager.opponentHandle].map((handle): [string, MemberRecord] =>
        [handle, { handle, name: name(handle) }]))),
      status: wager.status,
      winnerName: wager.winnerHandle === null ? null : name(wager.winnerHandle),
      loserName: wager.loserHandle === null ? null : name(wager.loserHandle),
    })),
    receipts: state.receipts.map((receipt) => ({
      beliefId: receipt.beliefId,
      shortHash: shortHash(receipt),
      memberName: name((state.app && source.identities?.member(state.app, receipt.memberId)) || receipt.memberId),
      quote: receipt.quote,
      status: receipt.status,
      explorerUrl: receipt.explorerUrl,
      beliefAt: receipt.beliefAt,
      url: receiptPath(receipt),
    })),
  };
}

export function buildBoardCard(source: GroupSource, groupId: string): BoardCardData | undefined {
  const board = buildBoard(source, groupId);
  if (!board) return undefined;
  return {
    groupLabel: board.groupLabel,
    dateLabel: dateLabel(board.updatedAt),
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
  const receipt = belief ? source.receipts.get(String(belief.beliefId)) : undefined;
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

/** The /api/ prefixes this API answers. */
export const publicApiPrefixes = ["/api/receipts/", "/api/groups/", "/api/rivalries/", "/api/demo/"] as const;

const maxBodyBytes = 8 * 1024;
const idPattern = /^[A-Za-z0-9_.:-]{1,128}$/;

const memberId = z.string().min(1).max(32);
const messageBody = z.object({ memberId, text: z.string().trim().min(1).max(280), replyTo: z.string().min(1).max(128).optional() }).strict();
const reactionBody = z.object({ memberId, messageId: z.string().min(1).max(128), emoji: z.string().min(1).max(16) }).strict();
const marketBody: z.ZodType<DemoMarketMove> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("perp"), symbol: z.string().min(1).max(16), deltaPct: z.number().finite().min(-90).max(300) }).strict(),
  z.object({ kind: z.literal("event"), marketId: z.string().min(1).max(64), resolve: z.enum(["yes", "no"]) }).strict(),
]);

const securityHeaders = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function json(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    ...securityHeaders, "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(text),
  }).end(text);
}

function png(response: ServerResponse, bytes: Uint8Array, head: boolean): void {
  response.writeHead(200, { ...securityHeaders, "content-type": "image/png", "content-length": bytes.byteLength });
  response.end(head ? undefined : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

const fail = (response: ServerResponse, status: number) => json(response, status, { error: status === 404 ? "not found" : "bad request" });

/** The body as JSON, or undefined when it's over 8KB or not JSON. */
async function readJson(request: IncomingMessage): Promise<unknown> {
  if (Number(request.headers["content-length"]) > maxBodyBytes) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBodyBytes) return undefined;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8") || "{}");
  } catch {
    return undefined;
  }
}

/** A path segment, decoded, or undefined when it isn't a plain ID. */
function segment(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    const decoded = decodeURIComponent(raw);
    return idPattern.test(decoded) ? decoded : undefined;
  } catch {
    return undefined;
  }
}

export interface PublicApiDeps extends GroupSource {
  /** The /demo sandboxes, one per viewer; without them the /api/demo/ routes are 404. */
  demo?: DemoSessionPool;
  /** The key behind real groups' board links (groupShareToken). */
  shareSecret: string;
  logger?: Pick<Console, "warn">;
}

const demoCookie = "bluff_demo_sid";
const demoActions = new Set(["reset", "message", "react", "market"]);

/** The caller's demo session ID: the x-bluff-demo-session header, else the cookie. */
function sessionOf(request: IncomingMessage): string | undefined {
  const header = request.headers["x-bluff-demo-session"];
  if (typeof header === "string" && header) return header;
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === demoCookie) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** Hands a new session's ID back, as the cookie and (for header clients) the header. */
function keepSession(response: ServerResponse, sessionId: string): void {
  response.setHeader("set-cookie", `${demoCookie}=${sessionId}; Path=/; HttpOnly; SameSite=Lax`);
  response.setHeader("x-bluff-demo-session", sessionId);
}

export function createPublicApi({ demo, shareSecret, logger = console, ...source }: PublicApiDeps): PublicApi {
  /** Whether `key` is the group's share key, compared in constant time. */
  function keyFits(groupId: string, key: string | null): boolean {
    if (!key) return false;
    const expected = Buffer.from(groupShareToken(groupId, shareSecret));
    const given = Buffer.from(key);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  /** The caller's own sandbox, else (no live session) the most recently used one: read-only demo links still render. */
  const demoReader = (sessionId: string | undefined) => demo?.find(sessionId) ?? demo?.latest();

  /** A real group's board, only with its key; its card link carries the key on. */
  function realBoard(groupId: string, key: string | null): PublicBoardResponse | undefined {
    if (!keyFits(groupId, key)) return undefined;
    const board = buildBoard(source, groupId);
    return board && { ...board, cardPngUrl: `${board.cardPngUrl}?k=${encodeURIComponent(key!)}` };
  }

  /** The demo group's sandbox for a read; with no live sandbox at all, a fresh one for this caller. */
  async function demoBoardSandbox(request: IncomingMessage, response: ServerResponse): Promise<DemoSandbox | undefined> {
    if (!demo) return undefined;
    const sessionId = sessionOf(request);
    const found = demoReader(sessionId);
    if (found) return found;
    const fresh = await demo.acquire(sessionId);
    if (fresh.created) keepSession(response, fresh.sessionId);
    return fresh.sandbox;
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
      } else {
        const input = marketBody.safeParse(body);
        if (!input.success) return fail(response, 400);
        next = await sandbox.moveMarket(input.data);
      }
    }
    json(response, 200, next);
  }

  return async (request, response, path) => {
    try {
      const parts = path.split("/").slice(2);
      const [area, rawId, leaf, ...rest] = parts;
      if (area === "demo") {
        if (parts.length !== 2) return fail(response, 404);
        return await demoRoute(request, response, rawId ?? "");
      }
      const head = request.method === "HEAD";
      if (request.method !== "GET" && !head) return fail(response, 404);
      const id = segment(rawId);
      if (id === undefined || rest.length) return fail(response, 404);
      const sessionId = sessionOf(request);
      const key = new URL(request.url ?? "/", "http://localhost").searchParams.get("k");
      const isDemoGroup = demo !== undefined && id === demoGroupId;
      if (area === "receipts" && leaf === undefined) {
        const found = (await buildReceipt(source, id)) ?? await demoReader(sessionId)?.receipt(id);
        return found ? json(response, 200, found) : fail(response, 404);
      }
      if (area === "receipts" && leaf === "card.png") {
        const data = buildReceiptCard(source, id) ?? demoReader(sessionId)?.receiptCardData(id);
        return data ? png(response, renderReceiptCardPng(data), head) : fail(response, 404);
      }
      if (area === "groups" && leaf === "board") {
        const found = isDemoGroup ? (await demoBoardSandbox(request, response))?.board() : realBoard(id, key);
        return found ? json(response, 200, found) : fail(response, 404);
      }
      if (area === "groups" && leaf === "card.png") {
        const data = isDemoGroup
          ? (await demoBoardSandbox(request, response))?.boardCardData()
          : keyFits(id, key) ? buildBoardCard(source, id) : undefined;
        return data ? png(response, renderBoardCardPng(data), head) : fail(response, 404);
      }
      if (area === "rivalries" && leaf === "card.png") {
        const data = buildRivalryCard(source, id) ?? demoReader(sessionId)?.rivalryCardData(id);
        return data ? png(response, renderRivalryCardPng(data), head) : fail(response, 404);
      }
      return fail(response, 404);
    } catch (error) {
      if (error instanceof DemoError) return json(response, error.status, { error: error.message });
      logger.warn("public API request failed");
      if (!response.headersSent && !response.destroyed) json(response, 500, { error: "something broke" });
    }
  };
}
