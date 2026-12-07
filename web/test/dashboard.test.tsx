import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import { ridge } from "../src/lib/dots.ts";
import { agentReadout, assetName, assetsOf, routeOf, pnlPath, weightsOf, type Asset } from "../src/screens/Dashboard.tsx";
import type {
  DashboardAgent,
  DashboardLeg,
  DashboardOpenCard,
  DashboardPosition,
  DashboardSummaryResponse,
  GuardVerificationResponse,
  LiveMarketsResponse,
  PayoffView,
  PortfolioBuildResponse,
  PublicTakeResponse,
} from "../src/public-api.ts";
import { SessionContext, type Session } from "../src/session.ts";

const payoff: PayoffView = {
  totalCostUsd: 20,
  maxLossUsd: 20,
  scenarios: [],
  curve: {
    kind: "moves",
    points: [
      { movePct: -40, pnlUsd: -11 },
      { movePct: 0, pnlUsd: -5 },
      { movePct: 12, pnlUsd: 16.8 },
      { movePct: 60, pnlUsd: 26 },
    ],
  },
};

const nvda: DashboardPosition = {
  id: "41",
  offerId: "card-nvda",
  cardOfferId: "card-nvda",
  side: "call",
  source: "imessage",
  groupId: "group-one",
  groupLabel: "market group",
  quote: "lol jensen's cooking again, i'm not selling",
  authorName: "sam",
  openedAt: Date.now() - 3_600_000,
  amountUsd: 20,
  currentValueUsd: 24.2,
  pnlUsd: 4.2,
  pnlPct: 21,
  pnlDirection: "up",
  legs: [
    { kind: "perp", label: "long nvda", symbol: "NVDA", side: "long", reason: "gains as nvda rises.", spendUsd: 15, entryLabel: "$182.40", markLabel: "$190.10", pnlUsd: 0.63 },
    { kind: "event", label: "yes on nvda hits $200 by dec 31", symbol: "NVDA-200", side: "yes", reason: "pays $1 a contract if it closes above.", spendUsd: 5, entryLabel: "44¢", markLabel: "—", pnlUsd: 3.57 },
  ],
  payoff,
  receiptId: "rcpt-nvda",
  explorerUrl: "https://solscan.io/tx/abc",
};

const fed: DashboardPosition = {
  ...nvda,
  id: "42",
  offerId: "card-fed:fade",
  cardOfferId: "card-fed",
  side: "fade",
  source: "telegram",
  groupLabel: "rates desk",
  quote: "fed cuts in december, lock it",
  amountUsd: 10,
  currentValueUsd: 8.9,
  pnlUsd: -1.1,
  pnlPct: -11,
  pnlDirection: "down",
  legs: [{ kind: "event", label: "no on fed cuts in december", symbol: "FED-DEC", side: "no", reason: "pays $1 unless the fed cuts.", spendUsd: 10, entryLabel: "38¢", markLabel: "34¢", pnlUsd: -1.1 }],
  payoff: { totalCostUsd: 10, maxLossUsd: 10, scenarios: [], curve: { kind: "binary", rightUsd: 16.3, wrongUsd: -10 } },
  receiptId: null,
  explorerUrl: null,
};

const solCard: DashboardOpenCard = {
  offerId: "card-sol",
  source: "web",
  groupId: "group-one",
  groupLabel: "market group",
  quote: "lowkey think sol pumps this week",
  authorName: "maya",
  legs: [
    { kind: "perp", label: "long sol", symbol: "SOL", side: "long", reason: "gains as sol rises." },
    { kind: "event", label: "yes on sol above $240 friday", symbol: "SOL-240", side: "yes", reason: "pays $1 if sol closes above $240." },
  ],
  minCallUsd: 7,
  previewUsd: 20,
  payoff,
  expiresAt: Date.now() + 3 * 3_600_000,
  callersCount: 1,
  fadersCount: 0,
  receiptId: null,
};

function summary(over: Partial<DashboardSummaryResponse> = {}): DashboardSummaryResponse {
  return {
    mode: "live",
    member: { displayName: "sam", walletAddress: null, signer: "active", paused: false, balanceUsd: 412, connectedSources: ["imessage", "telegram", "web"] },
    metrics: {
      totalDeployedUsd: 30,
      totalEquityUsd: 124.8,
      unrealizedPnlUsd: 3.1,
      realizedPnlUsd: 11.1,
      netPnlUsd: 14.2,
      pnlDirection: "up",
      openCount: 2,
      closedCount: 3,
      hitRatePct: 62,
      beliefsLogged: 21,
      allTalkCount: 4,
    },
    positions: [nvda, fed],
    openCards: [solCard],
    settled: [
      {
        id: "s1", kind: "position", side: "call", source: "imessage", groupLabel: "market group", quote: "btc 100k this month",
        outcome: "right", verdictLine: "fine. you called it.", pnlUsd: 6.4, pnlDirection: "up", settledAt: Date.UTC(2026, 11, 2), receiptId: "rcpt-btc",
      },
    ],
    rivalries: [
      {
        offerId: "card-nvda", quote: "lol jensen's cooking again", subject: "nvda", leader: "callers", settled: false, cardPngUrl: "/x.png",
        callers: [{ name: "sam", amountLabel: "$20", pnlLabel: "+$4.20" }], faders: [{ name: "maya", amountLabel: "$10", pnlLabel: "−$2.10" }],
      },
    ],
    ...over,
  };
}

const live: LiveMarketsResponse = {
  asOf: Date.UTC(2026, 11, 6),
  source: "live",
  perpCount: 4,
  eventCount: 2,
  spotCount: 3,
  featuredSpots: [
    { symbol: "SOL", name: "Solana", mint: "So11111111111111111111111111111111111111112", markUsd: 150.1 },
    { symbol: "JUP", name: "Jupiter", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", markUsd: 0.8123 },
  ],
  featuredPerps: [
    { symbol: "NVDA", name: "Nvidia", assetClass: "equity", markUsd: 190.1, tickSize: 0.01, isolatedOnly: true, maxLeverage: 10 },
    { symbol: "SOL", name: "Solana", assetClass: "crypto", markUsd: 150.2, tickSize: 0.01, isolatedOnly: true, maxLeverage: 20 },
    { symbol: "BTC", name: "Bitcoin", assetClass: "crypto", markUsd: 96_400, tickSize: 1, isolatedOnly: true, maxLeverage: 20 },
  ],
  featuredEvents: [
    { marketId: "BTC-150K", eventTitle: "Bitcoin price", title: "BTC above $150k by Dec 31", yesCents: 12, noCents: 88, volumeUsd: 40_000, closesAt: Date.UTC(2026, 11, 31) },
    { marketId: "FED-DEC", eventTitle: "Fed decision in December", title: "Fed cuts in December", yesCents: 62, noCents: 38, volumeUsd: 900_000, closesAt: Date.UTC(2026, 11, 17) },
  ],
  policySummary: { allowedPrograms: [], transferRulesCount: 0, systemTransferAllowed: false, maxLeverage: 20 },
};

interface Seen {
  method: string;
  url: string;
  body: unknown;
  auth: string | null;
}

/** A fetch that answers like the server's dashboard and takes routes, and records what it was asked. */
function server(routes: Record<string, (body: unknown) => { status?: number; json: unknown }>) {
  const seen: Seen[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen.push({ method, url, body, auth: headers.authorization ?? null });
      const route = routes[`${method} ${url}`];
      if (!route) return new Response(JSON.stringify({ error: "not here" }), { status: 404 });
      const { status = 200, json } = route(body);
      return new Response(JSON.stringify(json), { status });
    }),
  );
  return seen;
}

const memberSession: Session = {
  ready: true,
  address: "7xKqAbCdEfGh3fP2",
  signIn: async () => "7xKqAbCdEfGh3fP2",
  accessToken: async () => "token-1",
  addSigners: async () => undefined,
  removeSigners: async () => undefined,
  applePay: async () => undefined,
};

function open(path: string, session: Session | null = path === "/dashboard" ? memberSession : null) {
  const user = userEvent.setup();
  const app = <App path={path} />;
  render(session ? <SessionContext.Provider value={session}>{app}</SessionContext.Provider> : app);
  return user;
}

const panelOf = (name: RegExp) => screen.getByRole("tabpanel", { name });
const positionsOf = () => panelOf(/^Portfolio/);
const railOf = () => screen.getByRole("complementary", { name: "account" });
const ticketOf = () => within(railOf()).getByRole("region", { name: "ticket" });
const tradeOf = () => within(ticketOf()).getByRole("tabpanel", { name: "Trade" });
const deltaOf = () => document.querySelector<HTMLElement>(".db-delta")!;

/** Opens the dashboard tab whose name starts with `name`. */
async function openTab(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("tab", { name: new RegExp(`^${name}`) }));
}

describe("/dashboard", () => {
  it("opens the signed-in member's workspace: equity over the horizon, the KPI bar, tabs and the holdings table", async () => {
    const seen = server({ "GET /api/dashboard/summary": () => ({ json: summary() }) });
    open("/dashboard");
    expect(await screen.findByText("$124")).toBeTruthy();
    expect(screen.getByText(".80")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Portfolio value");
    // At rest the delta is all-time net P&L, the series the horizon plots.
    expect(within(deltaOf()).getByText("▲ +$14.20").classList.contains("tone-gain")).toBe(true);
    expect(within(deltaOf()).getByText("Net P&L · All time")).toBeTruthy();
    const chart = screen.getByRole("img", { name: "net p&l over time, 1 settled: now ▲ +$14.20" });
    expect(chart.classList.contains("tone-gain")).toBe(true);
    // The status pill: who, and whether focal can trade for them; and where they text focal from.
    expect(screen.getByRole("link", { name: "sam · Active" }).getAttribute("href")).toBe("/access");
    expect(screen.getByText("iMessage · Telegram · Web")).toBeTruthy();

    // Four figures under the chart: cash, what's invested, open P&L against it ($3.10 on $30), and what's been banked.
    const kpis = screen.getByLabelText("account figures");
    const figure = (term: string) => within(kpis).getByText(term).parentElement!;
    expect(within(kpis).getAllByRole("term").map((t) => t.textContent)).toEqual(["Buying power", "Invested", "Unrealized P&L", "Realized P&L"]);
    expect(within(figure("Buying power")).getByText("$412.00")).toBeTruthy();
    expect(within(figure("Invested")).getByText("$30.00")).toBeTruthy();
    expect(within(figure("Invested")).getByText("2 open")).toBeTruthy();
    expect(within(figure("Unrealized P&L")).getByText("▲ +$3.10").classList.contains("tone-gain")).toBe(true);
    expect(within(figure("Unrealized P&L")).getByText("+10.3%").classList.contains("tone-gain")).toBe(true);
    expect(within(figure("Realized P&L")).getByText("▲ +$11.10").classList.contains("tone-gain")).toBe(true);
    expect(within(figure("Realized P&L")).getByText("3 closed")).toBeTruthy();

    // Portfolio, Agents and Activity always; Ideas only because a group chat has one open. Agents counts only live
    // agents, and shows no count when there are none (this server has no agents route).
    expect(within(screen.getByRole("tablist", { name: "dashboard" })).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Portfolio 2", "Agents", "Activity 1", "Ideas 1"]);
    expect(screen.getByRole("tab", { name: "Portfolio 2" }).getAttribute("aria-selected")).toBe("true");
    // The summary and the agents beside it, then the live markets the ticket trades.
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["GET /api/dashboard/summary", "GET /api/dashboard/agents", "GET /api/markets/live"]);
    expect(seen[0]!.auth).toBe("Bearer token-1");

    // Each row is named by what it holds, then the idea and where it was said; its share of everything, value over
    // cost, the return.
    const positions = positionsOf();
    expect(within(positions).getAllByText(/./, { selector: ".db-pos-main .db-asset" }).map((t) => t.textContent)).toEqual([
      "NVDA + NVDA hits $200 by dec 31 · Yes",
      "Fed cuts in december · No",
    ]);
    const nvdaRow = within(positions).getByRole("button", { name: /^NVDA \+ NVDA hits/ }).closest("li")!;
    expect(nvdaRow.querySelector(".db-meta")!.textContent).toBe("“lol jensen's cooking again, i'm not selling” · iMessage · vs maya · you're ahead");
    expect(within(nvdaRow).getByText("$24.20")).toBeTruthy();
    expect(within(nvdaRow).getByText("$20.00 cost")).toBeTruthy();
    expect(within(nvdaRow).getByText("▲ +$4.20").closest(".tone-gain")).toBeTruthy();
    expect(within(nvdaRow).getByText("+21%")).toBeTruthy();
    const fedRow = within(positions).getByRole("button", { name: /^Fed cuts in december · No/ }).closest("li")!;
    expect(within(fedRow).getByText("▼ −$1.10").closest(".tone-loss")).toBeTruthy();
    expect(within(fedRow).getByText("−11%")).toBeTruthy();
    // One picture: $24.20 and $8.90 open beside $412 of cash, each a share of the $445.10 whole; no venue split.
    expect(nvdaRow.querySelector(".db-pos-wt")!.textContent).toBe("5% of all");
    expect(fedRow.querySelector(".db-pos-wt")!.textContent).toBe("2% of all");
    const cash = within(positions).getByRole("listitem", { name: "cash" });
    expect(cash.textContent).toBe("CashUSDC · ready to trade93% of all$412.00Add");
    expect(within(positions).queryByRole("img", { name: /^Allocation/ })).toBeNull();
    // The shared nav marks where the member is.
    expect(within(screen.getByRole("navigation", { name: "main" })).getByRole("link", { name: "Dashboard" }).getAttribute("aria-current")).toBe("page");
    // No fake-terminal labels and no poker words left on the sheet.
    expect(document.body.textContent).not.toMatch(/#(control|holdings|thesis|proposed)|\/belief|\/legs/);
    expect(document.body.textContent).not.toMatch(/\b(Fold|Folded|Fade|Faded|Call|Waiting|Friends|Settled hit rate|hit rate)\b/);
  });

  it("keeps a solo investor's tabs to Portfolio, Agents and Activity, with no zero counts", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ openCards: [], rivalries: [], settled: [] }) }) });
    open("/dashboard");
    await screen.findByText("$124");
    expect(within(screen.getByRole("tablist", { name: "dashboard" })).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Portfolio 2", "Agents", "Activity"]);
    expect(screen.queryByRole("tabpanel", { name: /^Ideas/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/Waiting|Friends|Settled 0/);
  });

  it("prints a multi-leg holding's shared ticker in capitals", async () => {
    const btc: DashboardPosition = {
      ...nvda,
      id: "46",
      legs: [
        { ...nvda.legs[0]!, symbol: "BTC", side: "short", label: "short btc" },
        { ...nvda.legs[1]!, symbol: "BTC-47500", label: "yes on btc dips to $47,500 by dec 31" },
      ],
    };
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ positions: [btc], rivalries: [] }) }) });
    open("/dashboard");
    await screen.findByText("$124");
    expect(within(positionsOf()).getByText("BTC · Short + BTC dips to $47,500 by dec 31 · Yes")).toBeTruthy();
  });

  it("keeps the Trade | Build ticket and buying power in the rail, and splits nothing by venue", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary() }), "GET /api/markets/live": () => ({ json: live }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const rail = railOf();
    expect(within(rail).getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Buying power"]);
    const wallets = within(rail).getByRole("region", { name: "wallets" });
    expect(within(wallets).getByText("$412")).toBeTruthy();
    expect(within(wallets).getByText("USDC")).toBeTruthy();
    // No venue-segregated exposure card, anywhere.
    expect(screen.queryByRole("region", { name: "Exposure" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/1x Perps|Predictions|Exposure by/);
    // One ticket, Trade first; Build keeps the belief studio.
    const switcher = within(ticketOf()).getByRole("tablist", { name: "ticket" });
    expect(within(switcher).getAllByRole("tab").map((t) => [t.textContent, t.getAttribute("aria-selected")])).toEqual([["Trade", "true"], ["Build", "false"]]);
    expect(await within(tradeOf()).findByRole("button", { name: "Buy NVDA · $20" })).toBeTruthy();
    within(switcher).getByRole("tab", { name: "Trade" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(within(switcher).getByRole("tab", { name: "Build" }).getAttribute("aria-selected")).toBe("true");
    expect(within(ticketOf()).getByRole("tabpanel", { name: "Build" })).toBeTruthy();
    expect(within(ticketOf()).queryByRole("tabpanel", { name: "Trade" })).toBeNull();
    // Stacked on a narrow screen, the tabs keep a jump to the ticket.
    expect(screen.getByRole("link", { name: "Trade" }).getAttribute("href")).toBe("#ticket");
    expect(ticketOf().id).toBe("ticket");
  });

  it("scrubs the horizon: the delta reads the point under the pointer and its date, then returns to all time", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary() }) });
    open("/dashboard");
    await screen.findByText("$124");
    const plot = screen.getByRole("img", { name: /^net p&l over time/ }).parentElement!;
    vi.spyOn(plot, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 240));
    // The path is [0, 6.4, 14.2]: the middle of the plot is the Dec 2 settle.
    fireEvent.pointerMove(plot, { clientX: 300 });
    expect(within(deltaOf()).getByText("▲ +$6.40")).toBeTruthy();
    expect(within(deltaOf()).getByText("Net P&L · Dec 2")).toBeTruthy();
    fireEvent.pointerMove(plot, { clientX: 2 });
    expect(within(deltaOf()).getByText("$0.00")).toBeTruthy();
    expect(within(deltaOf()).getByText("Net P&L · Start")).toBeTruthy();
    fireEvent.pointerOut(plot, { relatedTarget: document.body });
    expect(within(deltaOf()).getByText("▲ +$14.20")).toBeTruthy();
    expect(within(deltaOf()).getByText("Net P&L · All time")).toBeTruthy();
  });

  it("moves between tabs with the arrow keys", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary() }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    screen.getByRole("tab", { name: "Portfolio 2" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Agents" }));
    expect(screen.getByRole("tabpanel", { name: "Agents" })).toBeTruthy();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Activity 1" }).getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Ideas 1" }).getAttribute("aria-selected")).toBe("true");
  });

  it("tones the chart and the change clay when it's down, and says when the signer is paused", async () => {
    const down = summary({
      metrics: { ...summary().metrics, netPnlUsd: -8, unrealizedPnlUsd: -3, pnlDirection: "down" },
      member: { ...summary().member, paused: true },
    });
    server({ "GET /api/dashboard/summary": () => ({ json: down }), "GET /api/markets/live": () => ({ json: live }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    expect(within(deltaOf()).getByText("▼ −$8.00").classList.contains("tone-loss")).toBe(true);
    expect(within(screen.getByLabelText("account figures")).getByText("−10%").classList.contains("tone-loss")).toBe(true);
    expect(screen.getByRole("img", { name: /^net p&l over time/ }).classList.contains("tone-loss")).toBe(true);
    expect(screen.getByRole("link", { name: "sam · Paused" }).getAttribute("href")).toBe("/access");
    const wallets = screen.getByRole("region", { name: "wallets" });
    expect(within(wallets).getByText("Paused")).toBeTruthy();
    expect(within(wallets).getByRole("link", { name: "Manage access" }).getAttribute("href")).toBe("/access");
    await openTab(user, "Ideas");
    expect(screen.getByText("focal is paused. Turn it back on in Access.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Invest $20" }).hasAttribute("disabled")).toBe(true);
    // The ticket can't trade either, and says where to turn it back on.
    const trade = within(tradeOf());
    expect((await trade.findByRole("button", { name: "Buy NVDA · $20" })).hasAttribute("disabled")).toBe(true);
    expect(trade.getByRole("link", { name: "Turn it back on" }).getAttribute("href")).toBe("/access");
  });

  it("sends a member without a signer to finish setup", async () => {
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary({ member: { ...summary().member, signer: "none" } }) }),
      "GET /api/markets/live": () => ({ json: live }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    expect(screen.getByRole("link", { name: "sam · Finish setup" }).getAttribute("href")).toBe("/setup");
    const trade = within(tradeOf());
    const go = await trade.findByRole("button", { name: "Buy NVDA · $20" });
    expect(go.hasAttribute("disabled")).toBe(true);
    expect(trade.getByText(/^Finish setup to trade from here\./)).toBeTruthy();
    expect(trade.getByRole("link", { name: "Set up signer" }).getAttribute("href")).toBe("/setup");
    await user.click(go);
    expect(seen.some((s) => s.method === "POST")).toBe(false);
    expect(within(screen.getByRole("region", { name: "wallets" })).getByRole("link", { name: "Set up signer" }).getAttribute("href")).toBe("/setup");
    await openTab(user, "Ideas");
    expect(screen.getByText("Finish setup to invest from here.")).toBeTruthy();
  });

  it("filters positions by source", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary() }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const sources = screen.getByRole("radiogroup", { name: "source" });
    // Only sources with something open: no empty web or x option.
    expect(within(sources).getAllByRole("radio").map((r) => r.textContent)).toEqual(["All", "iMessage", "Telegram"]);

    await user.click(within(sources).getByRole("radio", { name: "Telegram" }));
    expect(within(positionsOf()).queryByText(/“lol jensen's cooking/)).toBeNull();
    expect(within(positionsOf()).getByText(/“fed cuts in december/)).toBeTruthy();

    await user.click(within(sources).getByRole("radio", { name: "iMessage" }));
    expect(within(positionsOf()).getByText(/“lol jensen's cooking/)).toBeTruthy();
    expect(within(positionsOf()).queryByText(/“fed cuts in december/)).toBeNull();

    await user.click(within(sources).getByRole("radio", { name: "All" }));
    expect(within(positionsOf()).getByText(/“fed cuts in december/)).toBeTruthy();
  });

  it("hides the source filter when everything comes from one source", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ positions: [nvda], openCards: [], settled: [] }) }) });
    open("/dashboard");
    await screen.findByText("$124");
    expect(screen.queryByRole("radiogroup", { name: "source" })).toBeNull();
    expect(within(positionsOf()).getByText(/“lol jensen's cooking/)).toBeTruthy();
  });

  it("connects a browser wallet and reads its mainnet balance", async () => {
    const address = "7xKqAbCdEfGhJkLmNpQrStUvWxYz23456789abc3fP2";
    const disconnect = vi.fn(async () => undefined);
    vi.stubGlobal("solflare", { isSolflare: true, publicKey: null, connect: async () => ({ publicKey: { toString: () => address } }), disconnect });
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      [`GET /api/wallet/balance?address=${address}`]: () => ({
        json: { address, cluster: "mainnet-beta", solBalance: 1.23456, usdcBalance: 412, rpcHost: "ny.rpc.orbitflare.com" },
      }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const wallets = screen.getByRole("region", { name: "wallets" });
    await user.click(within(wallets).getByRole("button", { name: "Connect wallet" }));
    expect(await within(wallets).findByText("1.2346 SOL")).toBeTruthy();
    expect(within(wallets).getByText("$412.00 USDC")).toBeTruthy();
    expect(within(wallets).getByText("7xKq…3fP2")).toBeTruthy();
    expect(seen.some((s) => s.url === `/api/wallet/balance?address=${address}`)).toBe(true);

    await user.click(within(wallets).getByRole("button", { name: "Disconnect" }));
    expect(disconnect).toHaveBeenCalled();
    expect(screen.queryByText("1.2346 SOL")).toBeNull();
    expect(within(wallets).getByRole("button", { name: "Connect wallet" })).toBeTruthy();
  });

  it("says where to get a wallet when the browser has none", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary() }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("button", { name: "Connect wallet" }));
    expect(screen.getByText(/no solana wallet in this browser/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "solflare" }).getAttribute("href")).toBe("https://solflare.com");
  });

  it("opens a position into its legs table, its payoff scrubber and its receipt", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary() }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const row = screen.getByRole("button", { name: /^NVDA \+ NVDA hits/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await user.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    const detail = document.getElementById(row.getAttribute("aria-controls")!)!;
    expect(within(detail).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Holding", "Entry", "Mark", "Spend", "P&L"]);
    const cells = (name: RegExp) => within(within(detail).getByRole("row", { name })).getAllByRole("cell").map((c) => c.textContent);
    // Asset first; where it was filled is the quiet proof under it.
    expect(within(detail).getByText("Phoenix 1x isolated · gains as nvda rises.")).toBeTruthy();
    expect(within(detail).getByText("Event · pays $1 a contract if it closes above.")).toBeTruthy();
    expect(cells(/^NVDA(?! hits)/)).toEqual(["$182.40", "$190.10", "$15.00", "▲ +$0.63"]);
    // The server's dash for an unreadable mark is said in words.
    expect(cells(/^NVDA hits \$200 by dec 31 · Yes/)).toEqual(["44¢", "no mark yet", "$5.00", "▲ +$3.57"]);
    expect(within(detail).getByRole("link", { name: "Receipt" }).getAttribute("href")).toBe("/r/rcpt-nvda");
    expect(within(detail).getByRole("link", { name: "Solscan ↗" }).getAttribute("href")).toBe("https://solscan.io/tx/abc");

    const slider = screen.getByRole("slider", { name: "payoff by price move" });
    expect(screen.getByText("max loss $20")).toBeTruthy();
    slider.focus();
    await user.keyboard("{End}");
    expect(slider.getAttribute("aria-valuenow")).toBe("60");
    expect(slider.getAttribute("aria-valuetext")).toBe("if it moves 60% your way: ▲ +$26.00");

    await user.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(row.getAttribute("aria-controls")!)).toBeNull();
  });

  it("names a spot leg by its symbol, with Spot as the proof in its drawer", async () => {
    const spot: DashboardPosition = {
      ...nvda,
      id: "44",
      offerId: "card-ai",
      cardOfferId: "card-ai",
      quote: "ai infra and solana defi rip",
      legs: [
        { kind: "spot", label: "hold sol", symbol: "SOL", side: "long", reason: "base solana asset, held in the wallet.", spendUsd: 10, entryLabel: "$142.00", markLabel: "$150.10", pnlUsd: 0.57 },
        nvda.legs[0]!,
      ],
    };
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ positions: [spot], rivalries: [] }) }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const row = screen.getByRole("button", { name: /^SOL \+ NVDA/ });
    expect(within(row).getByText("SOL + NVDA")).toBeTruthy();
    await user.click(row);
    const detail = document.getElementById(row.getAttribute("aria-controls")!)!;
    expect(within(detail).getByText("Spot · base solana asset, held in the wallet.")).toBeTruthy();
    expect(within(within(detail).getByRole("row", { name: /^SOL/ })).getAllByRole("cell").map((c) => c.textContent)).toEqual([
      "$142.00", "$150.10", "$10.00", "▲ +$0.57",
    ]);
  });

  it("closes only after reading the dollar figure back, then shows the new summary", async () => {
    const afterClose = summary({ positions: [fed], metrics: { ...summary().metrics, openCount: 1 } });
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "POST /api/dashboard/fold": () => ({ json: { realizedPnlUsd: 4.2, pnlDirection: "up", message: "folded. +$4.20 back to you.", summary: afterClose } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("button", { name: /^Close NVDA \+ NVDA hits/ }));
    expect(screen.getByText("Close for ~$24.20?")).toBeTruthy();
    expect(seen.some((s) => s.method === "POST")).toBe(false);

    // Cancel puts the Close button back, and nothing moved.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Close for ~$24.20?")).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Close NVDA \+ NVDA hits/ }));
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "folded. +$4.20 back to you.");
    const fold = seen.find((s) => s.method === "POST")!;
    expect(fold.url).toBe("/api/dashboard/fold");
    expect(fold.body).toEqual({ positionId: "41", confirm: true });
    expect(screen.queryByText(/lol jensen's cooking again, i'm not selling/)).toBeNull();
    expect(screen.getByRole("tab", { name: "Portfolio 1" })).toBeTruthy();
  });

  it("says a refused close inline, next to the row", async () => {
    server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "POST /api/dashboard/fold": () => ({ status: 409, json: { error: "that one's already folded." } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("button", { name: /^Close NVDA \+ NVDA hits/ }));
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("that one's already folded.");
    expect(alert.closest("li")!.contains(screen.getByRole("button", { name: /^NVDA \+ NVDA hits/ }))).toBe(true);
  });

  it("invests in an open group idea at a chosen amount and moves it into the portfolio", async () => {
    const called: DashboardPosition = { ...nvda, id: "43", offerId: "card-sol", cardOfferId: "card-sol", source: "web", quote: solCard.quote, amountUsd: 50, pnlUsd: 0, pnlPct: 0 };
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "POST /api/dashboard/action": () => ({
        json: { positionId: "43", message: "👀 in. long sol $37.50 · yes on sol above $240 $12.50", summary: summary({ openCards: [], positions: [nvda, fed, called] }) },
      }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Ideas 1");
    const waiting = panelOf(/^Ideas/);
    expect(within(waiting).getByText("“lowkey think sol pumps this week”")).toBeTruthy();
    expect(within(waiting).getByText("maya · Web · market group")).toBeTruthy();
    expect(within(waiting).getByText("SOL · 1x Long")).toBeTruthy();
    expect(within(waiting).getByText(/^Min \$7 · 1 in · 0 on the other side · \dh left$/)).toBeTruthy();
    expect(within(within(waiting).getByRole("radiogroup", { name: "amount" })).getAllByRole("radio").map((r) => r.textContent)).toEqual(["$10", "$20", "$50", "$100"]);

    // Under the minimum is refused before anything is sent.
    await user.type(within(waiting).getByLabelText("other amount"), "5");
    await user.click(within(waiting).getByRole("button", { name: "Invest $5" }));
    expect(screen.getByRole("alert").textContent).toBe("$5 is under the $7 minimum.");
    expect(seen.some((s) => s.method === "POST")).toBe(false);

    await user.click(within(within(waiting).getByRole("radiogroup", { name: "amount" })).getByRole("radio", { name: "$50" }));
    await user.click(within(within(waiting).getByRole("radiogroup", { name: "legs" })).getByRole("radio", { name: "Drop event" }));
    expect(within(waiting).getByText("The other side takes the whole idea.")).toBeTruthy();
    expect(within(waiting).getByRole("button", { name: "Take other side $50" }).hasAttribute("disabled")).toBe(true);
    await user.click(within(waiting).getByRole("button", { name: "Invest $50" }));

    expect(await screen.findByText(/👀 in\. long sol/)).toBeTruthy();
    const action = seen.find((s) => s.method === "POST")!;
    expect(action.url).toBe("/api/dashboard/action");
    expect(action.auth).toBe("Bearer token-1");
    expect(action.body).toEqual({ offerId: "card-sol", side: "call", amountUsd: 50, dropLeg: "event" });
    // It lands on the portfolio, with the new one in it; the idea is gone, and its head-to-head keeps Ideas up.
    expect(screen.getByRole("tab", { name: "Portfolio 3" }).getAttribute("aria-selected")).toBe("true");
    expect(within(positionsOf()).getByText(/^“lowkey think sol pumps this week” · Web$/)).toBeTruthy();
    await openTab(user, "Ideas");
    expect(within(panelOf(/^Ideas/)).queryByRole("list", { name: "open ideas" })).toBeNull();
    expect(within(panelOf(/^Ideas/)).getByRole("list", { name: "head to head" })).toBeTruthy();
  });

  it("drops the Ideas tab once the last group idea is taken, landing on the portfolio", async () => {
    server({
      "GET /api/dashboard/summary": () => ({ json: summary({ rivalries: [] }) }),
      "POST /api/dashboard/action": () => ({ json: { positionId: "47", message: "in. $20 on it.", summary: summary({ openCards: [], rivalries: [] }) } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Ideas 1");
    await user.click(screen.getByRole("button", { name: "Invest $20" }));
    expect(await screen.findByText("in. $20 on it.")).toBeTruthy();
    expect(within(screen.getByRole("tablist", { name: "dashboard" })).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Portfolio 2", "Agents", "Activity 1"]);
    expect(screen.getByRole("tab", { name: "Portfolio 2" }).getAttribute("aria-selected")).toBe("true");
  });

  it("takes the other side of a group idea at its preview amount", async () => {
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "POST /api/dashboard/action": () => ({ json: { positionId: "45", message: "faded. $20 against it.", summary: summary({ openCards: [] }) } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Ideas");
    await user.click(screen.getByRole("button", { name: "Take other side $20" }));
    expect(await screen.findByText("faded. $20 against it.")).toBeTruthy();
    expect(seen.find((s) => s.method === "POST")!.body).toEqual({ offerId: "card-sol", side: "fade", amountUsd: 20 });
  });

  it("shows the closed-trade ledger and realized P&L in the Activity tab", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary() }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Activity");
    const settled = panelOf(/^Activity/);
    expect(settled.querySelector(".db-summary")!.textContent).toBe("▲ +$11.10 realized · 3 closed");
    expect([...settled.querySelectorAll(".db-thead span")].map((h) => h.textContent)).toEqual(["Date", "Asset", "Direction", "Status", "Realized P&L", "Receipt"]);
    const row = within(settled).getByText("“btc 100k this month”").closest("li")!;
    expect(within(row).getByText("Dec 2")).toBeTruthy();
    expect(within(row).getByText("fine. you called it.")).toBeTruthy();
    expect(within(row).getByText("Long").classList.contains("db-side-long")).toBe(true);
    expect(within(row).getByText("Right")).toBeTruthy();
    expect(within(row).getByText("▲ +$6.40").classList.contains("tone-gain")).toBe(true);
    expect(within(row).getByRole("link", { name: "Receipt" }).getAttribute("href")).toBe("/r/rcpt-btc");
    expect(screen.queryByRole("tabpanel", { name: /^Portfolio/ })).toBeNull();
  });

  it("lists head-to-head group ideas under Ideas: the idea, the split, both sides and who's ahead", async () => {
    const settledFed = {
      offerId: "card-fed", quote: "fed cuts in december, lock it", subject: "25 bps decrease", leader: "faders" as const, settled: true, cardPngUrl: "/f.png",
      callers: [{ name: "dev", amountLabel: "$10", pnlLabel: "-$10" }], faders: [{ name: "sam", amountLabel: "$10", pnlLabel: "+$6.20" }, { name: "jo", amountLabel: "$5", pnlLabel: "+$3.10" }],
    };
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ rivalries: [...summary().rivalries, settledFed] }) }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Ideas");
    const friends = panelOf(/^Ideas/);
    expect(within(friends).getByRole("heading", { name: "Head to head" })).toBeTruthy();
    const [nvdaRival, fedRival] = within(friends).getAllByRole("listitem").filter((li) => li.classList.contains("db-rival"));
    expect(within(nvdaRival!).getByText("“lol jensen's cooking again”")).toBeTruthy();
    expect(nvdaRival!.querySelector(".db-rival-line")!.textContent).toBe("nvda · Live · Invested ahead");
    expect(within(nvdaRival!).getByRole("img", { name: "1 invested, 1 on the other side" })).toBeTruthy();
    expect(within(nvdaRival!).getByText("1 invested · $20.00")).toBeTruthy();
    expect(within(nvdaRival!).getByText("1 other side · $10.00")).toBeTruthy();
    expect(within(nvdaRival!).getByText("sam (you)")).toBeTruthy();
    expect(within(nvdaRival!).getByText("maya")).toBeTruthy();
    expect(within(nvdaRival!).getByText("▲ +$4.20")).toBeTruthy();
    expect(within(nvdaRival!).getByText("▼ −$2.10")).toBeTruthy();

    expect(fedRival!.querySelector(".db-rival-line")!.textContent).toBe("25 bps decrease · Closed · Other side won");
    expect(within(fedRival!).getByRole("img", { name: "1 invested, 2 on the other side" })).toBeTruthy();
    expect(within(fedRival!).getByText("2 other side · $15.00")).toBeTruthy();
    expect(within(fedRival!).getByText("▼ −$10")).toBeTruthy();
  });

  it("says who an open position is up against, from its card's live rivalry", async () => {
    // sam's other side of the fed idea is up against dev, and behind; the nvda position is ahead of maya.
    const fedRival = {
      offerId: "card-fed", quote: "fed cuts in december, lock it", subject: "fed", leader: "callers" as const, settled: false, cardPngUrl: "/f.png",
      callers: [{ name: "dev", amountLabel: "$10", pnlLabel: "+$1.10" }], faders: [{ name: "sam", amountLabel: "$10", pnlLabel: "-$1.10" }],
    };
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ rivalries: [...summary().rivalries, fedRival] }) }) });
    open("/dashboard");
    await screen.findByText("$124");
    expect(screen.getByText("· vs maya · you're ahead")).toBeTruthy();
    expect(screen.getByText("· vs dev · you're behind")).toBeTruthy();
  });

  it("leaves the head-to-head cue off a position nobody's on the other side of", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ rivalries: [] }) }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    expect(screen.queryByText(/vs .* · you're/)).toBeNull();
    // An open idea keeps the Ideas tab, but with no money on both sides there's no head-to-head under it.
    await openTab(user, "Ideas 1");
    expect(within(panelOf(/^Ideas/)).queryByRole("heading", { name: "Head to head" })).toBeNull();
  });

  it("switches the ticket to Build and builds a portfolio from a belief", async () => {
    const built: PortfolioBuildResponse = {
      id: "pf-2", name: "AI infra + Solana DeFi", thesis: "AI infra + Solana DeFi, no TSLA", summary: "Compute and the Solana rails it settles on.",
      holdings: [
        { symbol: "SOL", name: "Solana", venueKind: "spot", side: "long", targetBps: 3334, rationale: "Base Solana L1 asset held spot in wallet." },
        { symbol: "NVDA", name: "Nvidia", venueKind: "perp", side: "long", targetBps: 3333, rationale: "Core AI accelerator compute exposure." },
        { symbol: "AICAPEX-26", name: "AI CapEx", venueKind: "event", side: "yes", targetBps: 3333, rationale: "Prediction kicker on hyperscaler spend." },
      ],
      leftOut: [{ ticker: "TSLA", reason: "you asked to leave it out." }],
      coverage: "Checked 14 names against Jupiter and Phoenix.",
      minCallUsd: 15,
      previewUsd: 30,
      take: null,
      engine: "model",
    };
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "POST /api/portfolio/build": () => ({ json: built }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(within(ticketOf()).getByRole("tab", { name: "Build" }));
    const builder = within(ticketOf()).getByRole("tabpanel", { name: "Build" });
    expect(within(builder).getByLabelText("your belief").getAttribute("placeholder")).toBe("rate cuts send money back into ai and crypto this year, no memes");
    await user.type(within(builder).getByLabelText("your belief"), "AI infra + Solana DeFi, no TSLA");
    await user.click(within(builder).getByRole("button", { name: "Build" }));
    const tiles = await within(builder).findByRole("list", { name: "proposed holdings" });
    expect(seen.find((s) => s.method === "POST")!.body).toEqual({ belief: "AI infra + Solana DeFi, no TSLA", amountUsd: 20 });
    expect(within(tiles).getAllByRole("listitem").map((li) => li.querySelector(".pf-venue")!.textContent)).toEqual([
      "SOL · Jupiter Spot", "NVDA · Phoenix 1x", "YES · AI CapEx",
    ]);
    expect(within(tiles).getAllByText(/^33\.3% · \$6\.67$/)).toHaveLength(3);
    expect(within(builder).getByText("TSLA")).toBeTruthy();
    expect(within(builder).getByText("you asked to leave it out.")).toBeTruthy();
    expect(within(builder).getByText("Nothing moves until you confirm an amount in iMessage.")).toBeTruthy();
    // Each holding is its own row by share; nothing sums them up by venue.
    expect(within(builder).queryByRole("img", { name: /^Allocation/ })).toBeNull();
    // The ticket keeps its work while the member moves around the tabs.
    await openTab(user, "Activity");
    await openTab(user, "Portfolio");
    expect(within(builder).getByRole("list", { name: "proposed holdings" })).toBeTruthy();
  });

  it("guides an empty account: $0.00, three steps to start, and the Build ticket's ideas", async () => {
    const empty = summary({
      member: { ...summary().member, balanceUsd: 0 },
      metrics: { ...summary().metrics, totalEquityUsd: 0, totalDeployedUsd: 0, unrealizedPnlUsd: 0, openCount: 0, beliefsLogged: 0 },
      positions: [],
      rivalries: [],
    });
    let loads = 0;
    server({ "GET /api/dashboard/summary": () => (loads++, { json: empty }) });
    const user = open("/dashboard");
    expect(await screen.findAllByText("$0")).toHaveLength(2);
    expect(within(screen.getByLabelText("account figures")).getByText("Nothing in play")).toBeTruthy();
    expect(within(screen.getByRole("tablist", { name: "dashboard" })).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Portfolio", "Agents", "Activity 1", "Ideas 1"]);
    expect(screen.getByRole("tab", { name: "Portfolio" }).getAttribute("aria-selected")).toBe("true");
    // Nothing open, so no exposure to break down.
    expect(screen.queryByRole("region", { name: "Exposure" })).toBeNull();

    const steps = within(positionsOf()).getByRole("list", { name: "get started" });
    expect(within(steps).getAllByRole("listitem")).toHaveLength(3);
    expect(within(steps).getByRole("link", { name: /^Text focal an investment idea/ }).getAttribute("href")).toBe("/setup");

    // Funding opens the add-money sheet; closing it reads the account again.
    await user.click(within(steps).getByRole("button", { name: /^Add funds/ }));
    expect(screen.getByRole("dialog", { name: "add money" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "close" }));
    expect(screen.queryByRole("dialog", { name: "add money" })).toBeNull();
    await vi.waitFor(() => expect(loads).toBe(2));

    // The last step opens Build and puts the cursor in its field.
    await user.click(within(steps).getByRole("link", { name: /^Build your first portfolio/ }));
    expect(document.activeElement).toBe(screen.getByLabelText("your belief"));
    const ideas = within(railOf()).getByRole("list", { name: "ideas" });
    await user.click(within(ideas).getByRole("button", { name: "fed cuts rates before the end of the year" }));
    expect((screen.getByLabelText("your belief") as HTMLTextAreaElement).value).toBe("fed cuts rates before the end of the year");
  });

  it("marks a step done once it is", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ positions: [], rivalries: [] }) }) });
    open("/dashboard");
    await screen.findByText("$124");
    const steps = within(positionsOf()).getByRole("list", { name: "get started" });
    expect(within(steps).getByText("Done · $412.00 USDC ready")).toBeTruthy();
    expect(within(steps).getByText("Done · 21 ideas sent so far")).toBeTruthy();
  });

  it("adds money from the rail, and Escape closes the sheet", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary() }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(within(screen.getByRole("region", { name: "wallets" })).getByRole("button", { name: "Add money" }));
    expect(screen.getByRole("dialog", { name: "add money" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "add money" })).toBeNull();
  });

  it("finds SOL by search and buys it at 1x; leverage moves the same Buy to an isolated long", async () => {
    const bought: DashboardPosition = {
      ...nvda, id: "50", offerId: "manual-sol", cardOfferId: "manual-sol", source: "web", quote: "buy sol", amountUsd: 20, currentValueUsd: 20, pnlUsd: 0, pnlPct: 0,
      legs: [{ kind: "spot", label: "buy sol spot", symbol: "SOL", side: "buy", reason: "held in the wallet.", spendUsd: 20, entryLabel: "$150.10", markLabel: "$150.10", pnlUsd: 0 }],
      payoff: null, receiptId: null, explorerUrl: null,
    };
    const after = summary({ positions: [nvda, fed, bought], member: { ...summary().member, balanceUsd: 392 } });
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "GET /api/markets/live": () => ({ json: live }),
      "POST /api/dashboard/buy": () => ({ json: { positionId: "50", message: "in. $20 of sol, held in your wallet.", summary: after } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const trade = within(tradeOf());
    // One list, no venue tabs: popular names first, then the busiest events.
    const chips = await trade.findByRole("list", { name: "popular" });
    expect(within(chips).getAllByRole("button").map((b) => b.textContent)).toEqual(["NVDA", "SOL", "BTC", "Fed cuts in December", "BTC above $150k by Dec 31"]);
    expect(trade.queryByRole("tab")).toBeNull();

    await user.type(trade.getByLabelText("search assets"), "sol");
    const results = trade.getByRole("list", { name: "results" });
    expect(within(results).getAllByRole("button").map((b) => b.textContent)).toEqual(["SOLSolana$150.10"]);
    await user.click(within(results).getByRole("button", { name: /^SOL/ }));
    expect(trade.queryByRole("list", { name: "results" })).toBeNull();
    expect(within(trade.getByRole("radiogroup", { name: "side" })).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Buy", "Short"]);
    expect(within(trade.getByRole("radiogroup", { name: "leverage" })).getAllByRole("radio").map((r) => r.textContent)).toEqual(["1x", "2x", "3x", "5x", "10x", "20x"]);
    const preview = () => [...trade.getByLabelText("trade preview").querySelectorAll("div")].map((d) => d.textContent);
    expect(preview()).toEqual(["Exposure$20.00", "Max loss$20.00"]);

    // 5x on a Buy goes isolated long: the exposure, the bounded loss and the move that would close it.
    await user.click(within(trade.getByRole("radiogroup", { name: "leverage" })).getByRole("radio", { name: "5x" }));
    expect(preview()).toEqual(["Exposure$100.00 on $20 at 5x", "Max loss$20.00 isolated", "Est. liq. move~18% against you"]);
    expect(trade.getByRole("button", { name: "Buy SOL 5x · $20" })).toBeTruthy();
    await user.click(within(trade.getByRole("radiogroup", { name: "leverage" })).getByRole("radio", { name: "1x" }));

    await user.click(trade.getByRole("button", { name: "Buy SOL · $20" }));
    expect((await trade.findByRole("status")).textContent).toBe("in. $20 of sol, held in your wallet.");
    const buy = seen.find((s) => s.method === "POST")!;
    expect(buy.url).toBe("/api/dashboard/buy");
    expect(buy.auth).toBe("Bearer token-1");
    expect(buy.body).toEqual({ kind: "spot", symbol: "SOL", side: "buy", amountUsd: 20 });
    // The summary it came back with is the page now: SOL in the table, the cash it came from.
    expect(screen.getByRole("tab", { name: "Portfolio 3" }).getAttribute("aria-selected")).toBe("true");
    expect(within(positionsOf()).getByRole("button", { name: /^SOL/ })).toBeTruthy();
    expect(within(within(positionsOf()).getByRole("listitem", { name: "cash" })).getByText("$392.00")).toBeTruthy();
  });

  it("shorts NVDA at 5x isolated and shows the position it opened", async () => {
    const short: DashboardPosition = {
      ...nvda, id: "51", offerId: "manual-nvda", cardOfferId: "manual-nvda", source: "web", quote: "short nvda", amountUsd: 20, currentValueUsd: 20, pnlUsd: 0, pnlPct: 0,
      legs: [{ kind: "perp", label: "short nvda", symbol: "NVDA", side: "short", leverage: 5, reason: "gains as nvda falls.", spendUsd: 20, entryLabel: "$190.10", markLabel: "$190.10", pnlUsd: 0 }],
      payoff: null, receiptId: null, explorerUrl: "https://solscan.io/tx/short",
    };
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "GET /api/markets/live": () => ({ json: live }),
      "POST /api/dashboard/buy": () => ({ json: { positionId: "51", message: "in. short nvda 5x, $20 isolated.", summary: summary({ positions: [nvda, fed, short] }) } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const trade = within(tradeOf());
    await user.click(await trade.findByRole("button", { name: "NVDA" }));
    expect(trade.getByText("$190.10")).toBeTruthy();
    // NVDA trades as a perp only, so even Buy is a 1x long; its cap is 10x.
    expect(trade.getByLabelText("trade preview").textContent).toBe("Exposure$20.00Max loss$20.00 isolated");
    await user.click(within(trade.getByRole("radiogroup", { name: "side" })).getByRole("radio", { name: "Short" }));
    expect(within(trade.getByRole("radiogroup", { name: "leverage" })).getAllByRole("radio").map((r) => r.textContent)).toEqual(["1x", "2x", "3x", "5x", "10x"]);
    await user.click(within(trade.getByRole("radiogroup", { name: "leverage" })).getByRole("radio", { name: "5x" }));
    await user.click(trade.getByRole("button", { name: "Short NVDA 5x · $20" }));
    expect(await trade.findByText("in. short nvda 5x, $20 isolated.")).toBeTruthy();
    expect(seen.find((s) => s.method === "POST")!.body).toEqual({ kind: "perp", symbol: "NVDA", side: "short", amountUsd: 20, leverage: 5 });

    // Named by the asset in the table; the venue and the chain link wait in its drawer.
    const row = within(positionsOf()).getByRole("button", { name: /^NVDA · Short 5x/ });
    await user.click(row);
    const detail = document.getElementById(row.getAttribute("aria-controls")!)!;
    expect(within(detail).getByText("Phoenix 5x isolated · gains as nvda falls.")).toBeTruthy();
    expect(within(detail).getByRole("link", { name: "Solscan ↗" }).getAttribute("href")).toBe("https://solscan.io/tx/short");
  });

  it("buys Yes on an event at its live price, with the payout it would make", async () => {
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "GET /api/markets/live": () => ({ json: live }),
      "POST /api/dashboard/buy": () => ({ json: { positionId: "52", message: "in. yes on fed cuts in december, $20.", summary: summary() } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const trade = within(tradeOf());
    await user.type(await trade.findByLabelText("search assets"), "fed");
    await user.keyboard("{Enter}");
    expect(trade.getByText("Fed decision in December")).toBeTruthy();
    expect(within(trade.getByRole("radiogroup", { name: "side" })).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Yes 62¢", "No 38¢"]);
    expect(trade.queryByRole("radiogroup", { name: "leverage" })).toBeNull();
    expect(trade.getByLabelText("trade preview").textContent).toBe("Est. payout~$32.26 if YesMax loss$20.00");
    await user.click(trade.getByRole("button", { name: "Buy Yes · $20" }));
    expect(await trade.findByRole("status")).toBeTruthy();
    expect(seen.find((s) => s.method === "POST")!.body).toEqual({ kind: "event", symbol: "FED-DEC", side: "yes", amountUsd: 20 });
  });

  it("says a refused trade inline and keeps a custom amount", async () => {
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "GET /api/markets/live": () => ({ json: live }),
      "POST /api/dashboard/buy": () => ({ status: 409, json: { error: "$7 is under the $10 minimum to invest." } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const trade = within(tradeOf());
    await user.click(await trade.findByRole("button", { name: "BTC" }));
    await user.type(trade.getByLabelText("other trade amount"), "7");
    await user.click(trade.getByRole("button", { name: "Buy BTC · $7" }));
    expect((await trade.findByRole("alert")).textContent).toBe("$7 is under the $10 minimum to invest.");
    expect(seen.find((s) => s.method === "POST")!.body).toEqual({ kind: "perp", symbol: "BTC", side: "long", amountUsd: 7, leverage: 1 });
    expect(trade.queryByRole("status")).toBeNull();
    // Changing the trade clears the refusal.
    await user.click(within(trade.getByRole("radiogroup", { name: "trade amount" })).getByRole("radio", { name: "$50" }));
    expect(trade.queryByRole("alert")).toBeNull();
  });

  it("keeps the dashboard whole when live markets are offline, and tries again", async () => {
    let reads = 0;
    server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "GET /api/markets/live": () => (++reads === 1 ? { status: 503, json: {} } : { json: live }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const trade = within(tradeOf());
    expect(await trade.findByText("Live markets are offline right now. Your portfolio is unaffected.")).toBeTruthy();
    expect(within(positionsOf()).getByRole("listitem", { name: "cash" })).toBeTruthy();
    await user.click(trade.getByRole("button", { name: "Try again" }));
    expect(await trade.findByRole("button", { name: "Buy NVDA · $20" })).toBeTruthy();
  });

  it("offers phone sign-in without fetching an account when signed out", () => {
    const seen = server({});
    open("/dashboard", null);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Your focal portfolio");
    expect(screen.getByRole("link", { name: "Sign in with phone" }).getAttribute("href")).toBe("/setup");
    expect(seen).toEqual([]);
  });

  it("opens phone sign-in in place once the session is ready", async () => {
    const seen = server({});
    const signIn = vi.fn(async () => null);
    const user = open("/dashboard", { ...memberSession, address: null, signIn });
    await user.click(screen.getByRole("button", { name: "Sign in with phone" }));
    expect(signIn).toHaveBeenCalledOnce();
    expect(seen).toEqual([]);
  });

  it("says it's loading while the session starts", () => {
    const seen = server({});
    open("/dashboard", { ...memberSession, ready: false });
    expect(screen.getByRole("status").textContent).toBe("Loading your account…");
    expect(seen).toEqual([]);
  });

  it("keeps the dashboard private when the member has no access token", async () => {
    const seen = server({});
    open("/dashboard", { ...memberSession, accessToken: async () => null });
    expect(await screen.findByText("sign in first.")).toBeTruthy();
    expect(seen).toEqual([]);
  });

  it("offers a retry when the summary can't load", async () => {
    let calls = 0;
    server({ "GET /api/dashboard/summary": () => (++calls === 1 ? { status: 500, json: {} } : { json: summary() }) });
    const user = open("/dashboard");
    expect(await screen.findByText("Couldn’t load your numbers. Try again.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("$124")).toBeTruthy();
  });

  it("shows the signed-in member's focal wallet, copies its address, and its balance", async () => {
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary({ mode: "paper", member: { ...summary().member, displayName: "kai", walletAddress: "7xKqAbCdEfGh3fP2", balanceUsd: 88 } }) }),
    });
    const user = open("/dashboard", memberSession);
    const wallets = await screen.findByRole("region", { name: "wallets" });
    expect(within(wallets).getByText("$88")).toBeTruthy();
    expect(within(screen.getByLabelText("account figures")).getByText("$88.00")).toBeTruthy();
    expect(screen.getByText("Paper")).toBeTruthy();
    expect(screen.getByRole("link", { name: "kai · Active" })).toBeTruthy();
    expect(within(wallets).getByText("7xKq…3fP2").getAttribute("title")).toBe("7xKqAbCdEfGh3fP2");
    await user.click(within(wallets).getByRole("button", { name: "Copy address" }));
    expect(await navigator.clipboard.readText()).toBe("7xKqAbCdEfGh3fP2");
    expect(within(wallets).getByRole("button", { name: "Address copied" }).textContent).toBe("Copied");
    expect(seen[0]).toMatchObject({ url: "/api/dashboard/summary", auth: "Bearer token-1" });
  });
});

describe("/dashboard agents", () => {
  const nvdaAnalyst: DashboardAgent = {
    id: "ag-1",
    name: "Nvidia Analyst",
    focus: "Cover everything on NVDA",
    kind: "analyst",
    symbols: ["NVDA", "SOL"],
    status: "live",
    trigger: null,
    lastCheckedAt: Date.now() - 60_000,
    lastAlertAt: Date.now() - 2 * 3_600_000,
    lastAlertText: "nvda guided above the street; up 4% after hours.",
    createdAt: Date.now() - 86_400_000,
  };
  const solDip: DashboardAgent = {
    id: "ag-2",
    name: "SOL Dip Watcher",
    focus: "If SOL drops below $190, text me to buy $50",
    kind: "trigger",
    symbols: ["SOL"],
    status: "paused",
    trigger: { kind: "price", symbol: "SOL", direction: "below", targetValue: 190, currentValue: 218.5, action: { side: "buy", amountUsd: 50 } },
    lastCheckedAt: null,
    lastAlertAt: null,
    lastAlertText: null,
    createdAt: Date.now() - 3_600_000,
  };
  const fedOdds: DashboardAgent = {
    id: "ag-3",
    name: "Fed Cut Watcher",
    focus: "If Fed cut odds cross 70%, message me",
    kind: "trigger",
    symbols: ["FED-DEC"],
    status: "triggered",
    trigger: { kind: "odds", symbol: "FED-DEC", direction: "above", targetValue: 70, currentValue: 72 },
    lastCheckedAt: null,
    lastAlertAt: null,
    lastAlertText: null,
    createdAt: Date.now() - 7_200_000,
  };
  const agentsOf = () => panelOf(/^Agents/);
  const rowOf = (name: string) => within(agentsOf()).getByText(name).closest("li")!;

  it("lists each agent with its status, kind, mandate and live readout", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary() }), "GET /api/dashboard/agents": () => ({ json: { agents: [nvdaAnalyst, solDip, fedOdds] } }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    // One agent is live: the tab counts it.
    await openTab(user, "Agents 1");
    const panel = within(agentsOf());
    expect(panel.getAllByText(/./, { selector: ".db-agent-head .db-asset" }).map((n) => n.textContent)).toEqual(["Nvidia Analyst", "SOL Dip Watcher", "Fed Cut Watcher"]);

    const analyst = within(rowOf("Nvidia Analyst"));
    expect(analyst.getByText("Live").classList.contains("db-agent-live")).toBe(true);
    expect(analyst.getByText("Analyst")).toBeTruthy();
    expect(analyst.getByText("Watching NVDA, SOL")).toBeTruthy();
    expect(analyst.getByText("Last text · 2h ago · “nvda guided above the street; up 4% after hours.”")).toBeTruthy();
    expect(analyst.getByRole("button", { name: "Pause Nvidia Analyst" })).toBeTruthy();

    const dip = within(rowOf("SOL Dip Watcher"));
    expect(dip.getByText("Paused")).toBeTruthy();
    expect(dip.getByText("Trigger")).toBeTruthy();
    expect(dip.getByText("Below $190 · now $218.50 · ready $50 buy")).toBeTruthy();
    expect(dip.getByRole("button", { name: "Resume SOL Dip Watcher" })).toBeTruthy();

    const fired = within(rowOf("Fed Cut Watcher"));
    expect(fired.getByText("Triggered").classList.contains("db-agent-triggered")).toBe(true);
    expect(fired.getByText("Odds ≥ 70¢ · now 72¢")).toBeTruthy();
    expect(fired.getByRole("button", { name: "Re-arm Fed Cut Watcher" })).toBeTruthy();

    // Said once for the whole list; the rail keeps only the ticket and the wallets.
    expect(panel.getAllByText("Texts you in iMessage — nothing trades until you confirm.")).toHaveLength(1);
    expect(within(railOf()).queryByText(/agent/i)).toBeNull();
  });

  it("fills the field from a starter and adds the agent it makes", async () => {
    const made: DashboardAgent = { ...solDip, id: "ag-9", status: "live", focus: "If SOL drops below $190, text me to buy $50" };
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "GET /api/dashboard/agents": () => ({ json: { agents: [] } }),
      "POST /api/dashboard/agents": () => ({ json: { agent: made, agents: [made] } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Agents");
    const panel = within(agentsOf());
    expect(panel.getByText("No agents yet. Start from one above, or say your own.")).toBeTruthy();
    const field = panel.getByLabelText<HTMLInputElement>("Make focal your…");
    expect(field.placeholder).toBe("e.g. NVDA analyst, or if SOL drops below $190 text me to buy $50");
    expect(within(panel.getByRole("list", { name: "starters" })).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Cover everything on NVDA",
      "If SOL drops below $190, text me to buy $50",
      "If Fed cut odds cross 70%, message me",
    ]);

    await user.click(panel.getByRole("button", { name: "If SOL drops below $190, text me to buy $50" }));
    expect(field.value).toBe("If SOL drops below $190, text me to buy $50");
    expect(document.activeElement).toBe(field);
    expect(seen.some((s) => s.method === "POST")).toBe(false);

    await user.click(panel.getByRole("button", { name: "Add agent" }));
    expect(await panel.findByText("SOL Dip Watcher")).toBeTruthy();
    expect(seen.find((s) => s.method === "POST")).toMatchObject({
      url: "/api/dashboard/agents",
      body: { focus: "If SOL drops below $190, text me to buy $50" },
      auth: "Bearer token-1",
    });
    expect(field.value).toBe("");
    expect(screen.getByRole("tab", { name: "Agents 1" })).toBeTruthy();
  });

  it("asks for words before adding, and says a refused add inline", async () => {
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "GET /api/dashboard/agents": () => ({ json: { agents: [] } }),
      "POST /api/dashboard/agents": () => ({ status: 422, json: { error: "couldn't read a watch in that." } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Agents");
    const panel = within(agentsOf());
    await user.click(panel.getByRole("button", { name: "Add agent" }));
    expect(panel.getByRole("alert").textContent).toBe("Say what to watch, like “NVDA analyst”.");
    expect(seen.some((s) => s.method === "POST")).toBe(false);
    await user.type(panel.getByLabelText("Make focal your…"), "vibes");
    await user.click(panel.getByRole("button", { name: "Add agent" }));
    expect((await panel.findByRole("alert")).textContent).toBe("couldn't read a watch in that.");
    expect(panel.getByLabelText<HTMLInputElement>("Make focal your…").value).toBe("vibes");
  });

  it("pauses, resumes and re-arms an agent", async () => {
    let list = [nvdaAnalyst, solDip, fedOdds];
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "GET /api/dashboard/agents": () => ({ json: { agents: list } }),
      "POST /api/dashboard/agents/status": (body) => {
        const { id, status } = body as { id: string; status: DashboardAgent["status"] };
        list = list.map((a) => (a.id === id ? { ...a, status } : a));
        return { json: { agent: list.find((a) => a.id === id), agents: list } };
      },
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Agents 1");

    await user.click(within(rowOf("Nvidia Analyst")).getByRole("button", { name: "Pause Nvidia Analyst" }));
    expect(await within(rowOf("Nvidia Analyst")).findByRole("button", { name: "Resume Nvidia Analyst" })).toBeTruthy();
    expect(within(rowOf("Nvidia Analyst")).getByText("Paused")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Agents" }).getAttribute("aria-selected")).toBe("true");

    await user.click(within(rowOf("SOL Dip Watcher")).getByRole("button", { name: "Resume SOL Dip Watcher" }));
    expect(await within(rowOf("SOL Dip Watcher")).findByRole("button", { name: "Pause SOL Dip Watcher" })).toBeTruthy();

    await user.click(within(rowOf("Fed Cut Watcher")).getByRole("button", { name: "Re-arm Fed Cut Watcher" }));
    expect(await within(rowOf("Fed Cut Watcher")).findByText("Live")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Agents 2" })).toBeTruthy();

    expect(seen.filter((s) => s.method === "POST").map((s) => [s.url, s.body, s.auth])).toEqual([
      ["/api/dashboard/agents/status", { id: "ag-1", status: "paused" }, "Bearer token-1"],
      ["/api/dashboard/agents/status", { id: "ag-2", status: "live" }, "Bearer token-1"],
      ["/api/dashboard/agents/status", { id: "ag-3", status: "live" }, "Bearer token-1"],
    ]);
  });

  it("removes an agent", async () => {
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "GET /api/dashboard/agents": () => ({ json: { agents: [nvdaAnalyst, solDip] } }),
      "POST /api/dashboard/agents/delete": () => ({ json: { agents: [nvdaAnalyst] } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Agents");
    await user.click(within(rowOf("SOL Dip Watcher")).getByRole("button", { name: "Remove SOL Dip Watcher" }));
    expect(await within(agentsOf()).findByText("Nvidia Analyst")).toBeTruthy();
    await vi.waitFor(() => expect(within(agentsOf()).queryByText("SOL Dip Watcher")).toBeNull());
    expect(seen.find((s) => s.method === "POST")).toMatchObject({ url: "/api/dashboard/agents/delete", body: { id: "ag-2" } });
  });

  it("keeps the dashboard whole when agents aren't there, and tries again", async () => {
    let reads = 0;
    server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "GET /api/dashboard/agents": () => (++reads === 1 ? { status: 404, json: { error: "not here" } } : { json: { agents: [nvdaAnalyst] } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    expect(within(positionsOf()).getByRole("listitem", { name: "cash" })).toBeTruthy();
    await openTab(user, "Agents");
    const panel = within(agentsOf());
    expect(await panel.findByText("Agents are offline right now. Your portfolio is unaffected.")).toBeTruthy();
    expect(panel.queryByLabelText("Make focal your…")).toBeNull();
    await user.click(panel.getByRole("button", { name: "Try again" }));
    expect(await panel.findByText("Nvidia Analyst")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Agents 1" })).toBeTruthy();
  });

  it("reads a trigger's line and readiness in plain figures", () => {
    expect(agentReadout(solDip)).toBe("Below $190 · now $218.50 · ready $50 buy");
    expect(agentReadout({ symbols: [], trigger: { ...solDip.trigger!, direction: "above", currentValue: null, action: { side: "long", amountUsd: 20, leverage: 3 } } })).toBe(
      "Above $190 · no read yet · ready $20 long 3x",
    );
    expect(agentReadout({ symbols: [], trigger: { kind: "odds", symbol: "FED-DEC", direction: "below", targetValue: 0.3, currentValue: 0.62 } })).toBe("Odds ≤ 30¢ · now 62¢");
    expect(agentReadout({ symbols: [], trigger: null })).toBeNull();
  });
});

describe("the unified holdings", () => {
  it("weighs each position and idle cash against the whole, cash last, shares adding to 100", () => {
    expect(weightsOf([nvda, fed], 412)).toEqual({ positions: [5, 2], cash: 93 });
    // Unreadable cash counts as nothing, so the positions still split the whole.
    expect(weightsOf([nvda, fed], null)).toEqual({ positions: [73, 27], cash: 0 });
    expect(weightsOf([], 0)).toEqual({ positions: [], cash: 0 });
  });

  it("says a sliver of the whole as under one percent, not zero", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ member: { ...summary().member, balanceUsd: 5000 } }) }) });
    open("/dashboard");
    await screen.findByText("$124");
    const fedRow = within(positionsOf()).getByRole("button", { name: /^Fed cuts in december/ }).closest("li")!;
    expect(fedRow.querySelector(".db-pos-wt")!.textContent).toBe("<1% of all");
  });

  it("names a leg by what it holds, never where", () => {
    const leg = (over: Partial<DashboardLeg>) => ({ ...nvda.legs[0]!, ...over });
    expect(assetName(leg({ kind: "spot", symbol: "sol", side: "buy" }))).toBe("SOL");
    expect(assetName(leg({}))).toBe("NVDA");
    expect(assetName(leg({ leverage: 3 }))).toBe("NVDA · Long 3x");
    expect(assetName(leg({ side: "short", leverage: 5 }))).toBe("NVDA · Short 5x");
    expect(assetName(leg({ side: "short" }))).toBe("NVDA · Short");
    expect(assetName(leg({ kind: "event", symbol: "FED-DEC", side: "yes", label: "yes on fed cuts" }))).toBe("Fed cuts · Yes");
    expect(assetName(leg({ kind: "event", symbol: "FED-DEC", side: "no", label: "" }))).toBe("FED · No");
  });
});

describe("the trade ticket's routing", () => {
  const assets = assetsOf(live);
  const find = (symbol: string) => assets.find((a) => a.symbol === symbol)!;

  it("merges spot and perp quotes for one symbol into one asset, then events by volume", () => {
    expect(assets.map((a) => a.symbol)).toEqual(["SOL", "JUP", "NVDA", "BTC", "FED-DEC", "BTC-150K"]);
    expect(find("SOL")).toEqual({ kind: "price", key: "SOL", symbol: "SOL", name: "Solana", spot: { markUsd: 150.1 }, perp: { markUsd: 150.2, maxLeverage: 20 } });
    expect(find("JUP")).toMatchObject({ spot: { markUsd: 0.8123 }, perp: null });
    expect(find("NVDA")).toMatchObject({ spot: null, perp: { maxLeverage: 10 } });
  });

  it("buys spot at 1x, goes isolated long with leverage or with no spot, and shorts or takes a side", () => {
    const sol = find("SOL");
    const nvdaAsset = find("NVDA");
    const jup = find("JUP");
    const fedAsset: Asset = find("FED-DEC");
    expect(routeOf(sol, "buy", 1, 20)).toEqual({ kind: "spot", symbol: "SOL", side: "buy", amountUsd: 20 });
    expect(routeOf(sol, "buy", 3, 20)).toEqual({ kind: "perp", symbol: "SOL", side: "long", amountUsd: 20, leverage: 3 });
    expect(routeOf(nvdaAsset, "buy", 1, 20)).toEqual({ kind: "perp", symbol: "NVDA", side: "long", amountUsd: 20, leverage: 1 });
    expect(routeOf(nvdaAsset, "short", 5, 20)).toEqual({ kind: "perp", symbol: "NVDA", side: "short", amountUsd: 20, leverage: 5 });
    expect(routeOf(jup, "buy", 1, 20)).toEqual({ kind: "spot", symbol: "JUP", side: "buy", amountUsd: 20 });
    expect(routeOf(jup, "short", 1, 20)).toBeNull();
    expect(routeOf(fedAsset, "no", 1, 20)).toEqual({ kind: "event", symbol: "FED-DEC", side: "no", amountUsd: 20 });
    expect(routeOf(fedAsset, "buy", 1, 20)).toBeNull();
  });
});

describe("the halftone chart's path", () => {
  it("runs net P&L from zero through each settle, in time order, to where it stands now", () => {
    const settle = (settledAt: number, pnlUsd: number | null) => ({ ...summary().settled[0]!, settledAt, pnlUsd });
    const data = summary({ settled: [settle(3, -2), settle(1, 6.4), settle(2, null)] });
    expect(pnlPath(data)).toEqual([0, 6.4, 4.4, 14.2]);
  });

  it("maps the path into the chart's band, flat when nothing's moved", () => {
    expect(ridge([0, 10], 0)).toBeCloseTo(0.14);
    expect(ridge([0, 10], 1)).toBeCloseTo(0.7);
    expect(ridge([0, 10], 0.5)).toBeCloseTo(0.42);
    expect(ridge([0, 0], 0.7)).toBeCloseTo(1 / 3);
    expect(ridge([], 0.2)).toBeCloseTo(1 / 3);
  });
});

const take: PublicTakeResponse = {
  id: "tk1",
  source: "x",
  quote: "btc rips to 110k by new year",
  authorName: "@satsstacker",
  url: null,
  beliefs: [{ kind: "price", subject: "btc", direction: "up", stance: null, horizon: "by dec 31", confidence: "high", tell: null }],
  legs: [
    { kind: "perp", label: "long btc", symbol: "BTC", side: "long", reason: "gains as btc rises." },
    { kind: "event", label: "yes on btc above $110,000 on dec 31", symbol: "BTC-110K", side: "yes", reason: "pays $1 a contract above $110k." },
  ],
  minCallUsd: 7,
  previewUsd: 20,
  payoff,
  receiptId: "rcpt-tk1",
  cardPngUrl: "/api/takes/tk1/card.png",
  callersCount: 3,
  fadersCount: 1,
  createdAt: Date.now() - 600_000,
};

describe("/t/:id", () => {
  it("renders the card and rescales the payoff without submitting an order", async () => {
    const seen = server({
      "GET /api/takes/tk1": () => ({ json: take }),
    });
    const user = open("/t/tk1");
    expect(await screen.findByText("“btc rips to 110k by new year”")).toBeTruthy();
    expect(screen.getByText("bullish btc · by dec 31 · high")).toBeTruthy();
    expect(screen.getByRole("link", { name: "the belief receipt" }).getAttribute("href")).toBe("/r/rcpt-tk1");

    // $20 splits $15 perp / $5 kicker; $50 splits $37.50 / $12.50.
    expect(screen.getByText("$15")).toBeTruthy();
    expect(screen.getByText("max loss $20")).toBeTruthy();
    await user.click(within(screen.getByRole("radiogroup", { name: "amount" })).getByRole("radio", { name: "$50" }));
    expect(screen.getByText("$37.50")).toBeTruthy();
    expect(screen.getByText("$12.50")).toBeTruthy();
    expect(screen.getByText("max loss $50")).toBeTruthy();

    const slider = screen.getByRole("slider", { name: "payoff by price move" });
    slider.focus();
    await user.keyboard("{ArrowLeft}");
    expect(slider.getAttribute("aria-valuenow")).toBe("19");
    expect(slider.getAttribute("aria-valuetext")).toMatch(/^if btc rises 19%: /);

    expect(screen.getByText(/call or fade in your group chat/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "call $50" })).toBeNull();
    expect(seen.some((request) => request.url.endsWith("/act"))).toBe(false);
  });

  it("verifies the plan against the guards, again on every amount, side, leg and wallet change", async () => {
    const address = "9wFFyRfZBsuAha4YcuxcXLKwMxJR43S7fPfQLusDBzvT";
    vi.stubGlobal("phantom", { solana: { isPhantom: true, connect: async () => ({ publicKey: { toString: () => address } }) } });
    const plan = (body: { side: "call" | "fade"; amountUsd: number; walletAddress?: string }): GuardVerificationResponse => ({
      allowed: !body.walletAddress,
      refusalReason: body.walletAddress ? "the wallet has $3.00 usdc for $19.63." : null,
      side: body.side,
      requestedUsd: body.amountUsd,
      minimumUsd: 7,
      spendUsd: body.amountUsd - 0.37,
      remainderUsd: 0.37,
      maxLossUsd: body.amountUsd - 0.37,
      legs: [
        { kind: "perp", venue: "phoenix", label: "long BTC", symbol: "BTC", side: "long", lots: 15, markUsd: 96_400, notionalUsd: 14.46, feeReserveUsd: 0.05, collateralUsd: 14.63, leverage: 1 },
        { kind: "event", venue: "jupiter", label: "yes on btc above $110,000", marketId: "BTC-110K", outcome: "yes", depositUsd: 5, averagePriceCents: 44, estimatedContracts: 11.36, maxPayoutUsd: 11.36 },
      ],
      checks: [
        { label: "spends no more than the amount called", passed: true, detail: "$19.63 of $20.00 goes in; $0.37 stays in the wallet." },
        { label: "no token transfers", passed: true, detail: "the policy has no transfer rule." },
        ...(body.walletAddress ? [{ label: "wallet holds the usdc", passed: false, detail: "the wallet has $3.00 usdc for $19.63." }] : []),
      ],
    });
    const seen = server({
      "GET /api/takes/tk1": () => ({ json: take }),
      "POST /api/takes/tk1/verify": (body) => ({ json: plan(body as Parameters<typeof plan>[0]) }),
    });
    const user = open("/t/tk1");
    const verify = await screen.findByRole("region", { name: "verify before signing" });
    expect(await within(verify).findByText("$19.63 of $20.00 called")).toBeTruthy();
    expect(within(verify).getByText("$0.37 stays in your wallet · max loss $19.63")).toBeTruthy();
    expect(within(verify).getByText("phoenix · 15 lots at $96,400 · 1x isolated")).toBeTruthy();
    expect(within(verify).getByText("jupiter · about 11.4 contracts at 44¢ · pays up to $11.36")).toBeTruthy();
    expect(within(verify).getAllByRole("img", { name: "passed" })).toHaveLength(2);
    expect(within(verify).getByText("focal's guards would sign this.")).toBeTruthy();

    const verifies = () => seen.filter((s) => s.url === "/api/takes/tk1/verify").map((s) => s.body);
    await user.click(within(screen.getByRole("radiogroup", { name: "amount" })).getByRole("radio", { name: "$50" }));
    expect(await within(verify).findByText("$49.63 of $50.00 called")).toBeTruthy();
    await user.click(within(screen.getByRole("radiogroup", { name: "legs" })).getByRole("radio", { name: "drop event" }));
    await within(verify).findByText("$49.63 of $50.00 called");
    expect(verifies().at(-1)).toEqual({ side: "call", amountUsd: 50, dropLeg: "event" });

    // A fade takes the whole card: the dropped leg isn't sent.
    await user.click(within(verify).getByRole("radio", { name: "fade" }));
    expect(await within(verify).findByText("$49.63 of $50.00 faded")).toBeTruthy();
    expect(verifies().at(-1)).toEqual({ side: "fade", amountUsd: 50 });

    await user.click(within(verify).getByRole("button", { name: "connect a wallet to check its usdc" }));
    expect(await within(verify).findByRole("img", { name: "failed" })).toBeTruthy();
    expect(within(verify).getByText("refused. the wallet has $3.00 usdc for $19.63.")).toBeTruthy();
    expect(within(verify).getByText("checking the usdc in 9wFF…BzvT.")).toBeTruthy();
    expect(verifies().at(-1)).toEqual({ side: "fade", amountUsd: 50, walletAddress: address });
  });

  it("says when a take doesn't exist", async () => {
    server({});
    open("/t/nope");
    expect(await screen.findByText("that take doesn't exist. links are forever, typos aren't.")).toBeTruthy();
  });
});
