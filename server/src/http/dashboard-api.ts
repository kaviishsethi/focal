// /api/dashboard: a member's portfolio and their calls, fades and folds from the web.
//
//   GET  /api/dashboard/summary         signed in (Privy access token, as /api/setup/): every group they're in
//   POST /api/dashboard/action          {"offerId", "side": "call" | "fade", "amountUsd", "dropLeg"?: "perp" | "event"}
//   POST /api/dashboard/fold            {"positionId", "confirm": true}
//   POST /api/dashboard/buy             {"kind": "spot" | "perp" | "event", "symbol", "side": "buy" | "long" | "short" | "yes" | "no",
//                                        "amountUsd"}: one asset by hand (an event's symbol is its marketId), answered
//                                        as an action is (DashboardActionResponse)
//   GET  /api/dashboard/agents          the member's agents and watchers (DashboardAgentsResponse)
//   POST /api/dashboard/agents          {"focus", "name"?}: a new agent from the member's words (DashboardAgentResponse)
//   POST /api/dashboard/agents/status   {"id", "status": "live" | "paused"} (DashboardAgentResponse)
//   POST /api/dashboard/agents/delete   {"id"} (DashboardAgentsResponse)
//
// An agent only ever texts the member; none of these routes trades. Each is scoped to the signed-in member's handle:
// another member's agent is a 404.
//
// A signed-in action goes through web-trade.ts, the chat loop's own guards.
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { AgentLimitError, AgentStore, extractAgentSpec, maxAgentsPerMember, toDashboardAgent } from "../agents/index.ts";
import type { DashboardAgent } from "../agents/index.ts";
import { config as basketConfig } from "../basket/index.ts";
import type { ChatIdentities } from "../wallets/identities.ts";
import { identify, usdcBalance } from "../wallets/privy.ts";
import type { Identity, PrivySdk } from "../wallets/privy.ts";
import type { WalletStorage } from "../wallets/storage.ts";
import { buildDashboard, usd, pnlDirection } from "./dashboard.ts";
import type { DashboardSource, DashboardSummaryResponse, PnlDirection } from "./dashboard.ts";
import { amountMicros, bearerOf, fail, json, readJson } from "./respond.ts";
import { TradeRefusal } from "./web-trade.ts";
import type { WebTrade } from "./web-trade.ts";

// The JSON contract, copied verbatim into web/src/public-api.ts: change both together.
export interface DashboardActionResponse {
  /** The new position's ID, for a later fold. */
  positionId: string;
  /** What focal said about it, as the chat would. */
  message: string;
  summary: DashboardSummaryResponse;
}

export interface DashboardFoldResponse {
  realizedPnlUsd: number;
  pnlDirection: PnlDirection;
  message: string;
  summary: DashboardSummaryResponse;
}

export interface DashboardAgentsResponse {
  agents: DashboardAgent[];
}

export interface DashboardAgentResponse {
  agent: DashboardAgent;
  agents: DashboardAgent[];
}

const actionBody = z.object({
  offerId: z.string().min(1).max(128), side: z.enum(["call", "fade"]), amountUsd: z.number(),
  dropLeg: z.enum(["perp", "event"]).optional(),
}).strict();
const buyBody = z.object({
  kind: z.enum(["spot", "perp", "event"]), symbol: z.string().min(1).max(128), side: z.enum(["buy", "long", "short", "yes", "no"]),
  amountUsd: z.number().positive(),
  leverage: z.number().int().min(1).max(basketConfig.perp.maxLeverage).optional(),
}).strict();
const foldBody = z.object({ positionId: z.string().regex(/^\d{1,15}$/), confirm: z.literal(true) }).strict();
const agentBody = z.object({ focus: z.string().trim().min(2).max(280), name: z.string().trim().min(1).max(40).optional() }).strict();
const agentStatusBody = z.object({ id: z.string().min(1).max(128), status: z.enum(["live", "paused"]) }).strict();
const agentDeleteBody = z.object({ id: z.string().min(1).max(128) }).strict();

export type DashboardApi = (request: IncomingMessage, response: ServerResponse, path: string) => Promise<void>;

export const dashboardApiPrefix = "/api/dashboard/";

export interface DashboardApiDeps {
  /** focal's own database, read as the boards read it. */
  source: DashboardSource;
  trade: WebTrade;
  wallets: Pick<WalletStorage, "member">;
  identities: Pick<ChatIdentities, "handleOf">;
  /** Privy, for the signed-in routes; without it they answer 503. */
  privy: PrivySdk | null;
  /** Whether calls move real money (the live executor) or are paper. */
  live: boolean;
  /** Test seams: who a token is, and a wallet's USDC. */
  identify?: (token: string) => Promise<Identity | null>;
  balance?: (walletId: string) => Promise<bigint | null>;
  /** The members' agents; one on `source.db` when absent. */
  agents?: AgentStore;
  logger?: Pick<Console, "warn">;
}

export function createDashboardApi({
  source, trade, wallets, identities, privy, live, logger = console, agents = new AgentStore(source.db),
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

  function agentViews(handle: string): DashboardAgent[] {
    const now = Date.now();
    const catalog = source.catalog.forTime(now);
    return agents.list(handle).map((agent) => toDashboardAgent(agent, catalog, now));
  }

  /** The agent routes, each on the signed-in member's own agents only. */
  function agentRoute(response: ServerResponse, route: string, handle: string, body: unknown): void {
    const now = Date.now();
    const view = (id: string) => agentViews(handle).find((agent) => agent.id === id)!;
    if (route === "GET agents") return json(response, 200, { agents: agentViews(handle) } satisfies DashboardAgentsResponse);
    if (route === "POST agents") {
      const input = agentBody.safeParse(body);
      if (!input.success) return fail(response, 400, "say what to watch, like: cover everything on nvidia.");
      const spec = extractAgentSpec(input.data.focus, source.catalog.forTime(now), now);
      try {
        const created = agents.create(handle, { ...spec, name: input.data.name ?? spec.name }, now);
        return json(response, 200, { agent: view(created.id), agents: agentViews(handle) } satisfies DashboardAgentResponse);
      } catch (error) {
        if (error instanceof AgentLimitError) return fail(response, 409, `you've got ${maxAgentsPerMember} agents already. delete one first.`);
        throw error;
      }
    }
    if (route === "POST agents/status") {
      const input = agentStatusBody.safeParse(body);
      if (!input.success) return fail(response, 400, "say which agent and live or paused.");
      if (!agents.get(handle, input.data.id)) return fail(response, 404, "no agent like that.");
      agents.setStatus(handle, input.data.id, input.data.status, now);
      return json(response, 200, { agent: view(input.data.id), agents: agentViews(handle) } satisfies DashboardAgentResponse);
    }
    const input = agentDeleteBody.safeParse(body);
    if (!input.success) return fail(response, 400, "say which agent.");
    if (!agents.remove(handle, input.data.id)) return fail(response, 404, "no agent like that.");
    json(response, 200, { agents: agentViews(handle) } satisfies DashboardAgentsResponse);
  }

  async function signedIn(request: IncomingMessage, response: ServerResponse, route: string): Promise<void> {
    const body = route.startsWith("GET ") ? (request.resume(), undefined) : await readJson(request);
    if (!who) return fail(response, 503, "sign-in isn't set up here.");
    const token = bearerOf(request);
    const identity = token ? await who(token) : null;
    if (!identity) return fail(response, 401, "sign in first.");
    if (!identity.handle) return fail(response, 403, "add your phone number first.");
    const { handle } = identity;
    if (route === "GET summary") return json(response, 200, await summary(handle));
    if (route === "GET agents" || route.startsWith("POST agents")) return agentRoute(response, route, handle, body);
    if (route === "POST action") {
      const input = actionBody.safeParse(body);
      const amount = input.success ? amountMicros(input.data.amountUsd) : undefined;
      if (!input.success || amount === undefined) return fail(response, 400, "say an amount, like 20.");
      const done = await trade.act(handle, chatHandles(handle).map((entry) => entry.handle), {
        offerId: input.data.offerId, side: input.data.side, amountMicros: amount, dropLeg: input.data.dropLeg,
      });
      return json(response, 200, { positionId: done.positionId, message: done.message, summary: await summary(handle) } satisfies DashboardActionResponse);
    }
    if (route === "POST buy") {
      const input = buyBody.safeParse(body);
      const amount = input.success ? amountMicros(input.data.amountUsd) : undefined;
      if (!input.success || amount === undefined) return fail(response, 400, "say what to buy and an amount, like 20.");
      const { kind, symbol, side, leverage } = input.data;
      const done = await trade.buy(handle, { kind, symbol, side, amountMicros: amount, leverage });
      return json(response, 200, { positionId: done.positionId, message: done.message, summary: await summary(handle) } satisfies DashboardActionResponse);
    }
    const input = foldBody.safeParse(body);
    if (!input.success) return fail(response, 400, "confirm the close.");
    const folded = await trade.fold(handle, input.data.positionId);
    json(response, 200, {
      realizedPnlUsd: usd(folded.realizedPnlMicros), pnlDirection: pnlDirection(folded.realizedPnlMicros), message: folded.message,
      summary: await summary(handle),
    } satisfies DashboardFoldResponse);
  }

  const routes = new Set([
    "GET summary", "POST action", "POST fold", "POST buy", "GET agents", "POST agents", "POST agents/status", "POST agents/delete",
  ]);

  return async (request, response, path) => {
    const rest = path.slice(dashboardApiPrefix.length).replace(/\/+$/, "");
    const route = `${request.method} ${rest}`;
    if (!routes.has(route)) {
      request.resume();
      return fail(response, 404);
    }
    try {
      await signedIn(request, response, route);
    } catch (error) {
      if (error instanceof TradeRefusal) return fail(response, error.status, error.message);
      logger.warn("dashboard API request failed");
      if (!response.headersSent && !response.destroyed) json(response, 500, { error: "something broke" });
    }
  };
}
