// /api/dashboard: a member's portfolio and their calls, fades and folds from the web, in two modes with one JSON shape.
//
//   GET  /api/dashboard/summary         signed in (Privy access token, as /api/setup/): every group they're in
//   POST /api/dashboard/action          {"offerId", "side": "call" | "fade", "amountUsd", "dropLeg"?: "perp" | "event"}
//   POST /api/dashboard/fold            {"positionId", "confirm": true}
//   GET  /api/dashboard/demo/summary    the demo account (sam) in the visitor's own /demo session: no keys, no sign-in
//   POST /api/dashboard/demo/action     the same bodies, said in the demo chat as a reply to the card
//   POST /api/dashboard/demo/fold
//
// The demo uses the same session as /api/demo/ (the cookie, the x-bluff-demo-session header or ?session=), so a call
// made in the /demo chat is on the dashboard and one made here is in the chat. A signed-in action goes through
// web-trade.ts, the chat loop's own guards.
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import type { ChatIdentities } from "../wallets/identities.ts";
import { identify, usdcBalance } from "../wallets/privy.ts";
import type { Identity, PrivySdk } from "../wallets/privy.ts";
import type { WalletStorage } from "../wallets/storage.ts";
import { buildDashboard, usd, pnlDirection } from "./dashboard.ts";
import type { DashboardSource, DashboardSummaryResponse, PnlDirection } from "./dashboard.ts";
import { DemoError } from "./public-api.ts";
import type { DemoSessionPool } from "./demo-sandbox.ts";
import { amountMicros, bearerOf, fail, json, keepSession, readJson, sessionOf } from "./respond.ts";
import { TradeRefusal } from "./web-trade.ts";
import type { WebTrade } from "./web-trade.ts";

// The JSON contract, copied verbatim into web/src/public-api.ts: change both together.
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

const actionBody = z.object({
  offerId: z.string().min(1).max(128), side: z.enum(["call", "fade"]), amountUsd: z.number(),
  dropLeg: z.enum(["perp", "event"]).optional(),
}).strict();
const foldBody = z.object({ positionId: z.string().regex(/^\d{1,15}$/), confirm: z.literal(true) }).strict();

export type DashboardApi = (request: IncomingMessage, response: ServerResponse, path: string) => Promise<void>;

export const dashboardApiPrefix = "/api/dashboard/";

export interface DashboardApiDeps {
  /** Bluff's own database, read as the boards read it. */
  source: DashboardSource;
  trade: WebTrade;
  wallets: Pick<WalletStorage, "member">;
  identities: Pick<ChatIdentities, "handleOf">;
  /** Privy, for the signed-in routes; without it they answer 503. */
  privy: PrivySdk | null;
  /** Whether calls move real money (the live executor) or are paper. */
  live: boolean;
  demo?: DemoSessionPool;
  /** Test seams: who a token is, and a wallet's USDC. */
  identify?: (token: string) => Promise<Identity | null>;
  balance?: (walletId: string) => Promise<bigint | null>;
  logger?: Pick<Console, "warn">;
}

export function createDashboardApi({
  source, trade, wallets, identities, privy, live, demo, logger = console,
  identify: who = privy ? (token) => identify(privy, token) : undefined,
  balance = privy ? (walletId) => usdcBalance(privy, walletId).catch(() => null) : async () => null,
}: DashboardApiDeps): DashboardApi {
  /** Every chat identity bound to the member, their phone (an iMessage handle) first. */
  function chatHandles(handle: string) {
    const rows = source.db.prepare("SELECT app, handle FROM chat_identities WHERE member_handle = ?").all(handle);
    return [{ app: "imessage" as const, handle }, ...rows.map((row) => ({ app: row.app as "imessage" | "telegram", handle: String(row.handle) }))];
  }

  async function summary(handle: string): Promise<DashboardSummaryResponse> {
    const wallet = wallets.member(handle);
    const handles = chatHandles(handle);
    const groups = source.db.prepare(`SELECT group_id FROM chat_members WHERE handle IN (${handles.map(() => "?").join(", ")})
      GROUP BY group_id ORDER BY MAX(seen_at) DESC`)
      .all(...handles.map((entry) => entry.handle)).map((row) => String(row.group_id));
    // The setup name, then "call me", then the name they go by in their newest chat.
    const called = source.db.prepare("SELECT name FROM member_names WHERE handle = ?").get(handle)?.name;
    const name = wallet?.displayName ?? (typeof called === "string" ? called : undefined)
      ?? (groups[0] === undefined ? "you" : source.members.names(undefined, groups[0])(handle));
    return buildDashboard(source, {
      handle, chatHandles: handles,
      displayName: name, walletAddress: wallet?.address ?? null,
      signer: wallet?.signer ?? "none", paused: wallet?.paused ?? false,
      balanceMicros: wallet ? await balance(wallet.walletId) : null, groupIds: groups,
    }, live ? "live" : "paper");
  }

  async function signedIn(request: IncomingMessage, response: ServerResponse, route: string): Promise<void> {
    const body = route === "GET summary" ? (request.resume(), undefined) : await readJson(request);
    if (!who) return fail(response, 503, "sign-in isn't set up here.");
    const token = bearerOf(request);
    const identity = token ? await who(token) : null;
    if (!identity) return fail(response, 401, "sign in first.");
    if (!identity.handle) return fail(response, 403, "add your phone number first.");
    const { handle } = identity;
    if (route === "GET summary") return json(response, 200, await summary(handle));
    if (route === "POST action") {
      const input = actionBody.safeParse(body);
      const amount = input.success ? amountMicros(input.data.amountUsd) : undefined;
      if (!input.success || amount === undefined) return fail(response, 400, "say an amount, like 20.");
      const done = await trade.act(handle, chatHandles(handle).map((entry) => entry.handle), {
        offerId: input.data.offerId, side: input.data.side, amountMicros: amount, dropLeg: input.data.dropLeg,
      });
      return json(response, 200, { positionId: done.positionId, message: done.message, summary: await summary(handle) } satisfies DashboardActionResponse);
    }
    const input = foldBody.safeParse(body);
    if (!input.success) return fail(response, 400, "confirm the fold.");
    const folded = await trade.fold(handle, input.data.positionId);
    json(response, 200, {
      realizedPnlUsd: usd(folded.realizedPnlMicros), pnlDirection: pnlDirection(folded.realizedPnlMicros), message: folded.message,
      summary: await summary(handle),
    } satisfies DashboardFoldResponse);
  }

  async function demoRoute(request: IncomingMessage, response: ServerResponse, route: string): Promise<void> {
    const body = route === "GET summary" ? (request.resume(), undefined) : await readJson(request);
    if (!demo) return fail(response, 404);
    const { sessionId, sandbox, created } = await demo.acquire(sessionOf(request));
    if (created) keepSession(response, sessionId);
    if (route === "GET summary") return json(response, 200, sandbox.dashboard());
    if (route === "POST action") {
      const input = actionBody.safeParse(body);
      const amount = input.success ? amountMicros(input.data.amountUsd) : undefined;
      if (!input.success || amount === undefined) return fail(response, 400, "say an amount, like 20.");
      const done = await sandbox.act({ offerId: input.data.offerId, side: input.data.side, amountMicros: amount, dropLeg: input.data.dropLeg });
      return json(response, 200, done satisfies DashboardActionResponse);
    }
    const input = foldBody.safeParse(body);
    if (!input.success) return fail(response, 400, "confirm the fold.");
    const folded = await sandbox.fold(input.data.positionId);
    json(response, 200, {
      realizedPnlUsd: usd(folded.realizedPnlMicros), pnlDirection: pnlDirection(folded.realizedPnlMicros), message: folded.message,
      summary: folded.summary,
    } satisfies DashboardFoldResponse);
  }

  const routes = new Set(["GET summary", "POST action", "POST fold"]);

  return async (request, response, path) => {
    const rest = path.slice(dashboardApiPrefix.length).replace(/\/+$/, "");
    const isDemo = rest.startsWith("demo/");
    const route = `${request.method} ${isDemo ? rest.slice("demo/".length) : rest}`;
    if (!routes.has(route)) {
      request.resume();
      return fail(response, 404);
    }
    try {
      await (isDemo ? demoRoute : signedIn)(request, response, route);
    } catch (error) {
      if (error instanceof TradeRefusal || error instanceof DemoError) return fail(response, error.status, error.message);
      logger.warn("dashboard API request failed");
      if (!response.headersSent && !response.destroyed) json(response, 500, { error: "something broke" });
    }
  };
}
