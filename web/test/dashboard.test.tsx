import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import { ridge } from "../src/lib/dots.ts";
import { exposureOf, pnlPath } from "../src/screens/Dashboard.tsx";
import type {
  DashboardOpenCard,
  DashboardPosition,
  DashboardSummaryResponse,
  GuardVerificationResponse,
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
const positionsOf = () => panelOf(/^Positions/);
const railOf = () => screen.getByRole("complementary", { name: "account" });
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
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Net equity");
    // At rest the delta is all-time net P&L, the series the horizon plots.
    expect(within(deltaOf()).getByText("▲ +$14.20").classList.contains("tone-gain")).toBe(true);
    expect(within(deltaOf()).getByText("Net P&L · All time")).toBeTruthy();
    const chart = screen.getByRole("img", { name: "net p&l over time, 1 settled: now ▲ +$14.20" });
    expect(chart.classList.contains("tone-gain")).toBe(true);
    // The status pill: who, and whether focal can trade for them; and where they text focal from.
    expect(screen.getByRole("link", { name: "sam · Active" }).getAttribute("href")).toBe("/access");
    expect(screen.getByText("iMessage · Telegram · Web")).toBeTruthy();

    // Four figures under the chart: cash, what's in, open P&L against it ($3.10 on $30), and the settled hit rate.
    const kpis = screen.getByLabelText("account figures");
    const figure = (term: string) => within(kpis).getByText(term).parentElement!;
    expect(within(figure("Buying power")).getByText("$412.00")).toBeTruthy();
    expect(within(figure("Deployed")).getByText("$30.00")).toBeTruthy();
    expect(within(figure("Deployed")).getByText("2 open")).toBeTruthy();
    expect(within(figure("Unrealized P&L")).getByText("▲ +$3.10").classList.contains("tone-gain")).toBe(true);
    expect(within(figure("Unrealized P&L")).getByText("+10.3%").classList.contains("tone-gain")).toBe(true);
    expect(within(figure("Settled hit rate")).getByText("62%")).toBeTruthy();
    expect(within(figure("Settled hit rate")).getByText("3 settled")).toBeTruthy();

    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Positions 2", "Waiting 1", "Friends 1", "Settled 1"]);
    expect(screen.getByRole("tab", { name: "Positions 2" }).getAttribute("aria-selected")).toBe("true");
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["GET /api/dashboard/summary"]);
    expect(seen[0]!.auth).toBe("Bearer token-1");

    // Each row: the position, its exposure as a dot strip and holdings, value over cost, and the return.
    const positions = positionsOf();
    expect(within(positions).getAllByText(/./, { selector: ".db-legnames" }).map((t) => t.textContent)).toEqual(["NVDA 1x Long · NVDA Yes", "FED No"]);
    const nvdaRow = within(positions).getByRole("button", { name: /^Call “lol jensen's/ }).closest("li")!;
    expect(within(nvdaRow).getByText("$24.20")).toBeTruthy();
    expect(within(nvdaRow).getByText("$20.00 cost")).toBeTruthy();
    expect(within(nvdaRow).getByText("▲ +$4.20").closest(".tone-gain")).toBeTruthy();
    expect(within(nvdaRow).getByText("+21%")).toBeTruthy();
    const fedRow = within(positions).getByRole("button", { name: /^Fade “fed cuts/ }).closest("li")!;
    expect(within(fedRow).getByText("▼ −$1.10").closest(".tone-loss")).toBeTruthy();
    expect(within(fedRow).getByText("−11%")).toBeTruthy();
    // $15 perp and $5 event; all event on the fade.
    expect(within(nvdaRow).getByRole("img", { name: "Allocation: 75% 1x perp, 25% event" })).toBeTruthy();
    expect(within(fedRow).getByRole("img", { name: "Allocation: 100% event" })).toBeTruthy();
    // The shared nav marks where the member is.
    expect(within(screen.getByRole("navigation", { name: "main" })).getByRole("link", { name: "Dashboard" }).getAttribute("aria-current")).toBe("page");
    // No fake-terminal labels left on the sheet.
    expect(document.body.textContent).not.toMatch(/#(control|holdings|thesis|proposed)|\/belief|\/legs/);
  });

  it("keeps the Build ticket, buying power and exposure in the rail beside the column", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary() }) });
    open("/dashboard");
    await screen.findByText("$124");
    const rail = railOf();
    expect(within(rail).getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Build a portfolio", "Buying power", "Exposure"]);
    const wallets = within(rail).getByRole("region", { name: "wallets" });
    expect(within(wallets).getByText("$412")).toBeTruthy();
    expect(within(wallets).getByText("USDC")).toBeTruthy();
    // Open money by venue, each leg at spend plus P&L: perps $15.63, predictions $8.57 + $8.90; shares sum to 100.
    const exposure = within(rail).getByRole("region", { name: "Exposure" });
    expect([...exposure.querySelectorAll("dt")].map((d) => d.textContent)).toEqual(["1x Perps", "Predictions"]);
    expect([...exposure.querySelectorAll("dd")].map((d) => d.textContent)).toEqual(["$15.63 47%", "$17.47 53%"]);
    expect(within(exposure).getByRole("img", { name: "Allocation: 47% 1x perp, 53% event" })).toBeTruthy();
    // Stacked on a narrow screen, the tabs keep a jump to the ticket.
    expect(screen.getByRole("link", { name: "Build" }).getAttribute("href")).toBe("#build");
    expect(within(rail).getByRole("region", { name: "Build a portfolio" }).id).toBe("build");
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
    screen.getByRole("tab", { name: "Positions 2" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Waiting 1" }));
    expect(screen.getByRole("tabpanel", { name: "Waiting 1" })).toBeTruthy();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Settled 1" }).getAttribute("aria-selected")).toBe("true");
  });

  it("tones the chart and the change clay when it's down, and says when the signer is paused", async () => {
    const down = summary({
      metrics: { ...summary().metrics, netPnlUsd: -8, unrealizedPnlUsd: -3, pnlDirection: "down" },
      member: { ...summary().member, paused: true },
    });
    server({ "GET /api/dashboard/summary": () => ({ json: down }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    expect(within(deltaOf()).getByText("▼ −$8.00").classList.contains("tone-loss")).toBe(true);
    expect(within(screen.getByLabelText("account figures")).getByText("−10%").classList.contains("tone-loss")).toBe(true);
    expect(screen.getByRole("img", { name: /^net p&l over time/ }).classList.contains("tone-loss")).toBe(true);
    expect(screen.getByRole("link", { name: "sam · Paused" }).getAttribute("href")).toBe("/access");
    const wallets = screen.getByRole("region", { name: "wallets" });
    expect(within(wallets).getByText("Paused")).toBeTruthy();
    expect(within(wallets).getByRole("link", { name: "Manage access" }).getAttribute("href")).toBe("/access");
    await openTab(user, "Waiting");
    expect(screen.getByText("focal is paused. Turn it back on in Access.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Call $20" }).hasAttribute("disabled")).toBe(true);
  });

  it("sends a member without a signer to finish setup", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ member: { ...summary().member, signer: "none" } }) }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    expect(screen.getByRole("link", { name: "sam · Finish setup" }).getAttribute("href")).toBe("/setup");
    expect(within(screen.getByRole("region", { name: "wallets" })).getByRole("link", { name: "Set up signer" }).getAttribute("href")).toBe("/setup");
    await openTab(user, "Waiting");
    expect(screen.getByText("Finish setup to call from here.")).toBeTruthy();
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
    const row = screen.getByRole("button", { name: /^Call “lol jensen's/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await user.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    const detail = document.getElementById(row.getAttribute("aria-controls")!)!;
    expect(within(detail).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Holding", "Entry", "Mark", "Spend", "P&L"]);
    const cells = (name: RegExp) => within(within(detail).getByRole("row", { name })).getAllByRole("cell").map((c) => c.textContent);
    expect(within(detail).getByText("long nvda · gains as nvda rises.")).toBeTruthy();
    expect(cells(/^NVDA · 1x Long/)).toEqual(["$182.40", "$190.10", "$15.00", "▲ +$0.63"]);
    // The server's dash for an unreadable mark is said in words.
    expect(cells(/^NVDA · Yes/)).toEqual(["44¢", "no mark yet", "$5.00", "▲ +$3.57"]);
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

  it("shows a spot leg as a Spot holding", async () => {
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
    const row = screen.getByRole("button", { name: /^Call “ai infra/ });
    expect(within(row.closest("li")!).getByText("SOL Spot · NVDA 1x Long")).toBeTruthy();
    // The rail's exposure counts the spot leg too.
    expect([...screen.getByRole("region", { name: "Exposure" }).querySelectorAll("dt")].map((d) => d.textContent)).toEqual(["Spot", "1x Perps"]);
    await user.click(row);
    const detail = document.getElementById(row.getAttribute("aria-controls")!)!;
    expect(within(detail).getByText("hold sol · base solana asset, held in the wallet.")).toBeTruthy();
    expect(within(within(detail).getByRole("row", { name: /^SOL · Spot/ })).getAllByRole("cell").map((c) => c.textContent)).toEqual([
      "$142.00", "$150.10", "$10.00", "▲ +$0.57",
    ]);
  });

  it("folds only after reading the dollar figure back, then shows the new summary", async () => {
    const afterFold = summary({ positions: [fed], metrics: { ...summary().metrics, openCount: 1 } });
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "POST /api/dashboard/fold": () => ({ json: { realizedPnlUsd: 4.2, pnlDirection: "up", message: "folded. +$4.20 back to you.", summary: afterFold } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("button", { name: /^Fold “lol jensen's/ }));
    expect(screen.getByText("Fold for ~$24.20?")).toBeTruthy();
    expect(seen.some((s) => s.method === "POST")).toBe(false);

    // Cancel puts the fold button back, and nothing moved.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Fold for ~$24.20?")).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Fold “lol jensen's/ }));
    await user.click(screen.getByRole("button", { name: "Confirm fold" }));
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "folded. +$4.20 back to you.");
    const fold = seen.find((s) => s.method === "POST")!;
    expect(fold.url).toBe("/api/dashboard/fold");
    expect(fold.body).toEqual({ positionId: "41", confirm: true });
    expect(screen.queryByText(/“lol jensen's cooking again, i'm not selling”/)).toBeNull();
    expect(screen.getByRole("tab", { name: "Positions 1" })).toBeTruthy();
  });

  it("says a refused fold inline, next to the row", async () => {
    server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "POST /api/dashboard/fold": () => ({ status: 409, json: { error: "that one's already folded." } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("button", { name: /^Fold “lol jensen's/ }));
    await user.click(screen.getByRole("button", { name: "Confirm fold" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("that one's already folded.");
    expect(alert.closest("li")!.contains(screen.getByRole("button", { name: /^Call “lol jensen's/ }))).toBe(true);
  });

  it("calls a waiting card at a chosen amount and moves it into open positions", async () => {
    const called: DashboardPosition = { ...nvda, id: "43", offerId: "card-sol", cardOfferId: "card-sol", source: "web", quote: solCard.quote, amountUsd: 50, pnlUsd: 0, pnlPct: 0 };
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "POST /api/dashboard/action": () => ({
        json: { positionId: "43", message: "👀 in. long sol $37.50 · yes on sol above $240 $12.50", summary: summary({ openCards: [], positions: [nvda, fed, called] }) },
      }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Waiting 1");
    const waiting = panelOf(/^Waiting/);
    expect(within(waiting).getByText("“lowkey think sol pumps this week”")).toBeTruthy();
    expect(within(waiting).getByText("maya · Web · market group")).toBeTruthy();
    expect(within(waiting).getByText("SOL · 1x Long")).toBeTruthy();
    expect(within(waiting).getByText(/^Min \$7 · 1 called · 0 faded · \dh left$/)).toBeTruthy();
    expect(within(within(waiting).getByRole("radiogroup", { name: "amount" })).getAllByRole("radio").map((r) => r.textContent)).toEqual(["$10", "$20", "$50", "$100"]);

    // Under the minimum is refused before anything is sent.
    await user.type(within(waiting).getByLabelText("other amount"), "5");
    await user.click(within(waiting).getByRole("button", { name: "Call $5" }));
    expect(screen.getByRole("alert").textContent).toBe("$5 is under the $7 minimum.");
    expect(seen.some((s) => s.method === "POST")).toBe(false);

    await user.click(within(within(waiting).getByRole("radiogroup", { name: "amount" })).getByRole("radio", { name: "$50" }));
    await user.click(within(within(waiting).getByRole("radiogroup", { name: "legs" })).getByRole("radio", { name: "Drop event" }));
    expect(within(waiting).getByText("A fade takes the whole card.")).toBeTruthy();
    expect(within(waiting).getByRole("button", { name: "Fade $50" }).hasAttribute("disabled")).toBe(true);
    await user.click(within(waiting).getByRole("button", { name: "Call $50" }));

    expect(await screen.findByText(/👀 in\. long sol/)).toBeTruthy();
    const action = seen.find((s) => s.method === "POST")!;
    expect(action.url).toBe("/api/dashboard/action");
    expect(action.auth).toBe("Bearer token-1");
    expect(action.body).toEqual({ offerId: "card-sol", side: "call", amountUsd: 50, dropLeg: "event" });
    // It lands on Positions, with the new one in it and nothing left waiting.
    expect(screen.getByRole("tab", { name: "Positions 3" }).getAttribute("aria-selected")).toBe("true");
    expect(within(positionsOf()).getByRole("button", { name: /^Call “lowkey think sol/ })).toBeTruthy();
    await openTab(user, "Waiting 0");
    expect(screen.getByText("Nothing waiting on you.")).toBeTruthy();
  });

  it("fades a waiting card at its preview amount", async () => {
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary() }),
      "POST /api/dashboard/action": () => ({ json: { positionId: "45", message: "faded. $20 against it.", summary: summary({ openCards: [] }) } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Waiting");
    await user.click(screen.getByRole("button", { name: "Fade $20" }));
    expect(await screen.findByText("faded. $20 against it.")).toBeTruthy();
    expect(seen.find((s) => s.method === "POST")!.body).toEqual({ offerId: "card-sol", side: "fade", amountUsd: 20 });
  });

  it("shows the settled ledger, realized P&L and the hit rate in the Settled tab", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary() }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Settled");
    const settled = panelOf(/^Settled/);
    expect(settled.querySelector(".db-summary")!.textContent).toBe("▲ +$11.10 realized · 62% hit rate");
    const row = within(settled).getByText("“btc 100k this month”").closest("li")!;
    expect(within(row).getByText("Dec 2")).toBeTruthy();
    expect(within(row).getByText("fine. you called it.")).toBeTruthy();
    expect(within(row).getByText("Call").classList.contains("db-side-call")).toBe(true);
    expect(within(row).getByText("Right")).toBeTruthy();
    expect(within(row).getByText("▲ +$6.40").classList.contains("tone-gain")).toBe(true);
    expect(within(row).getByRole("link", { name: "Receipt" }).getAttribute("href")).toBe("/r/rcpt-btc");
    expect(screen.queryByRole("tabpanel", { name: /^Positions/ })).toBeNull();
  });

  it("lists friends: the take, the split, both sides and who's ahead", async () => {
    const settledFed = {
      offerId: "card-fed", quote: "fed cuts in december, lock it", subject: "25 bps decrease", leader: "faders" as const, settled: true, cardPngUrl: "/f.png",
      callers: [{ name: "dev", amountLabel: "$10", pnlLabel: "-$10" }], faders: [{ name: "sam", amountLabel: "$10", pnlLabel: "+$6.20" }, { name: "jo", amountLabel: "$5", pnlLabel: "+$3.10" }],
    };
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ rivalries: [...summary().rivalries, settledFed] }) }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await openTab(user, "Friends 2");
    const friends = panelOf(/^Friends/);
    const [nvdaRival, fedRival] = within(friends).getAllByRole("listitem").filter((li) => li.classList.contains("db-rival"));
    expect(within(nvdaRival!).getByText("“lol jensen's cooking again”")).toBeTruthy();
    expect(nvdaRival!.querySelector(".db-rival-line")!.textContent).toBe("nvda · Live · Callers ahead");
    expect(within(nvdaRival!).getByRole("img", { name: "1 called, 1 faded" })).toBeTruthy();
    expect(within(nvdaRival!).getByText("1 called · $20.00")).toBeTruthy();
    expect(within(nvdaRival!).getByText("1 faded · $10.00")).toBeTruthy();
    expect(within(nvdaRival!).getByText("sam (you)")).toBeTruthy();
    expect(within(nvdaRival!).getByText("maya")).toBeTruthy();
    expect(within(nvdaRival!).getByText("▲ +$4.20")).toBeTruthy();
    expect(within(nvdaRival!).getByText("▼ −$2.10")).toBeTruthy();

    expect(fedRival!.querySelector(".db-rival-line")!.textContent).toBe("25 bps decrease · Settled · Faders won");
    expect(within(fedRival!).getByRole("img", { name: "1 called, 2 faded" })).toBeTruthy();
    expect(within(fedRival!).getByText("2 faded · $15.00")).toBeTruthy();
    expect(within(fedRival!).getByText("▼ −$10")).toBeTruthy();
  });

  it("says who an open position is up against, from its card's live rivalry", async () => {
    // sam's fade on the fed card is up against dev, and behind; the nvda call is ahead of maya.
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

  it("leaves the friends cue off a position nobody's on the other side of", async () => {
    server({ "GET /api/dashboard/summary": () => ({ json: summary({ rivalries: [] }) }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    expect(screen.queryByText(/vs .* · you're/)).toBeNull();
    await openTab(user, "Friends 0");
    expect(screen.getByText("No group calls with friends yet. Back or fade a card in a group chat.")).toBeTruthy();
  });

  it("builds a portfolio from a belief in the rail's Build ticket", async () => {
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
    const builder = within(railOf()).getByRole("region", { name: "Build a portfolio" });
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
    expect(within(builder).getByRole("img", { name: "Allocation: 33% spot, 33% 1x perp, 33% event" })).toBeTruthy();
    // The ticket keeps its work while the member moves around the tabs.
    await openTab(user, "Settled");
    await openTab(user, "Positions");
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
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Positions 0", "Waiting 1", "Friends 0", "Settled 1"]);
    expect(screen.getByRole("tab", { name: "Positions 0" }).getAttribute("aria-selected")).toBe("true");
    // Nothing open, so no exposure to break down.
    expect(screen.queryByRole("region", { name: "Exposure" })).toBeNull();

    const steps = within(positionsOf()).getByRole("list", { name: "get started" });
    expect(within(steps).getAllByRole("listitem")).toHaveLength(3);
    expect(within(steps).getByRole("link", { name: /^Text focal an idea in iMessage/ }).getAttribute("href")).toBe("/setup");

    // Funding opens the add-money sheet; closing it reads the account again.
    await user.click(within(steps).getByRole("button", { name: /^Fund your wallet/ }));
    expect(screen.getByRole("dialog", { name: "add money" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "close" }));
    expect(screen.queryByRole("dialog", { name: "add money" })).toBeNull();
    await vi.waitFor(() => expect(loads).toBe(2));

    // The last step puts the cursor in the Build ticket.
    await user.click(within(steps).getByRole("link", { name: /^Or build your first portfolio/ }));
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

describe("the exposure breakdown", () => {
  it("values each venue at spend plus P&L, leaves out empty venues, and its shares add to 100", () => {
    const rows = exposureOf([nvda, fed]);
    expect(rows.map((r) => [r.label, Math.round(r.usd * 100) / 100, r.pct])).toEqual([
      ["1x Perps", 15.63, 47],
      ["Predictions", 17.47, 53],
    ]);
    expect(exposureOf([])).toEqual([]);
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
