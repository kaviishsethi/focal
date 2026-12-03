// The public pages' client: a stamped belief receipt, a group's scoreboard and the demo sandbox.
// Anyone with the link can read these without signing in. A real group's board link carries its
// share key (`?k=`), passed through as is; the demo keeps each viewer's own sandbox by a cookie.
// The shapes here are the contract both sides share.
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

async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new ApiError(res.status);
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

export const resetDemo = () => request<DemoStateResponse>("POST", "/api/demo/reset", {});
