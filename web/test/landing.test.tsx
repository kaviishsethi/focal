import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import { legDetail, legName, legTicker } from "../src/lib/cards.ts";
import { breakevenLabelLeft, curveAt, legShares, pnlAt, signedUsd } from "../src/lib/payoff.ts";
import type { PortfolioBuildResponse, PublicBoardResponse, PublicTakeResponse } from "../src/public-api.ts";

const take: PublicTakeResponse = {
  id: "btc-take",
  source: "x",
  quote: "btc rips to 110k",
  authorName: "@satsstacker",
  url: null,
  beliefs: [{ kind: "price", subject: "btc", direction: "up", stance: null, horizon: "by dec 31", confidence: "high", tell: null }],
  legs: [
    { kind: "perp", label: "long btc", symbol: "BTC", side: "long", reason: "gains as btc rises." },
    { kind: "event", label: "btc above $110,000", symbol: "BTC-110K", side: "yes", reason: "pays $1 a contract above $110k." },
  ],
  minCallUsd: 7,
  previewUsd: 20,
  payoff: {
    totalCostUsd: 20,
    maxLossUsd: 20,
    scenarios: [],
    curve: { kind: "moves", points: [{ movePct: -40, pnlUsd: -11 }, { movePct: 0, pnlUsd: -5 }, { movePct: 60, pnlUsd: 30 }] },
  },
  receiptId: "btc-receipt",
  cardPngUrl: "/api/takes/btc-take/card.png",
  callersCount: 0,
  fadersCount: 0,
  createdAt: Date.now(),
};

const portfolio: PortfolioBuildResponse = {
  id: "pf-1",
  name: "AI infra + Solana DeFi",
  thesis: "AI infrastructure and Solana DeFi rip this year, no TSLA",
  summary: "Compute and the Solana rails it settles on.",
  holdings: [
    { symbol: "SOL", name: "Solana", venueKind: "spot", side: "long", targetBps: 3400, rationale: "Base Solana L1 asset held spot in wallet." },
    { symbol: "JUP", name: "Jupiter", venueKind: "spot", side: "long", targetBps: 3300, rationale: "Solana liquidity router." },
    { symbol: "NVDA", name: "Nvidia", venueKind: "perp", side: "long", targetBps: 3300, rationale: "Core AI accelerator compute exposure." },
  ],
  leftOut: [{ ticker: "TSLA", reason: "you asked to leave it out." }],
  coverage: "Checked 14 AI and Solana names against Jupiter and Phoenix.",
  minCallUsd: 15,
  previewUsd: 20,
  take,
  engine: "deterministic",
};

const board = (over: Partial<PublicBoardResponse> = {}): PublicBoardResponse => ({
  groupId: "demo-harbor-crew", groupLabel: "harbor crew", updatedAt: 0, cardPngUrl: "",
  leaderboard: [], allTalk: [], rivalries: [], receipts: [],
  ...over,
});

type Route = unknown | { status: number; json: unknown };

/** A fetch that answers `METHOD url` from `routes` ({ status, json } for a refusal) and fails the network otherwise. */
function open(routes: Record<string, Route>) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const route = routes[`${init?.method ?? "GET"} ${url}`];
    if (route === undefined) throw new TypeError("network down");
    const refused = typeof route === "object" && route !== null && "status" in route ? (route as { status: number; json: unknown }) : null;
    return new Response(JSON.stringify(refused ? refused.json : route), { status: refused?.status ?? 200 });
  });
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(<App path="/" />);
  const posts = () => fetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([url, init]) => [url, JSON.parse(String(init!.body))]);
  return { user, fetch, posts };
}

describe("landing page", () => {
  it("lays out the page: one nav row, the pitch and its two ways in, three short sections and a one-row footer", async () => {
    const { fetch } = open({ "GET /api/takes": { takes: [] }, "GET /api/groups/demo-harbor-crew/board": board() });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Where conviction comes into focus.");
    const nav = screen.getByRole("navigation", { name: "main" });
    expect(within(nav).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["focal", "/"], ["Demo", "/demo"], ["Dashboard", "/dashboard"], ["Text focal", "/setup"],
    ]);
    const hero = screen.getByRole("region", { name: "Where conviction comes into focus." });
    expect(within(hero).getByRole("link", { name: "Text focal" }).getAttribute("href")).toBe("/setup");
    expect(within(hero).getByRole("link", { name: "Try demo" }).getAttribute("href")).toBe("/demo");
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Text focal directly. Own the portfolio.", "Nothing moves until you confirm.", "Proactive in your group chats too.",
    ]);
    // The DM, drawn: equal weights, as the code splits them.
    const thread = screen.getByRole("figure", { name: "an iMessage thread with focal" });
    expect(within(thread).getAllByText("33.3%")).toHaveLength(3);
    expect(within(thread).getByText("Filled on Solana.")).toBeTruthy();
    const safety = screen.getByRole("region", { name: "Nothing moves until you confirm." });
    expect(within(safety).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Confirm-only signing", "Zero open transfer authority", "Pause or revoke in one tap",
    ]);
    const footer = screen.getByRole("navigation", { name: "site" });
    expect(within(footer).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/demo", "/dashboard", "/setup", "/access"]);
    expect(screen.getByText("© 2026 focal")).toBeTruthy();
    // No old rails: no composer beside the studio, no fake-terminal prefixes.
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/(^|\s)[#/][a-z]/);
    expect(await screen.findByText("No public takes yet.")).toBeTruthy();
    expect(screen.getByText("No one’s on the board yet.")).toBeTruthy();
    expect(screen.getByText("Holdings, weights, and what’s left out appear here.")).toBeTruthy();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/groups/demo-harbor-crew/board", "/api/takes"]);
  });

  it("keeps the marketing copy short", () => {
    open({ "GET /api/takes": { takes: [] }, "GET /api/groups/demo-harbor-crew/board": board() });
    const words = (el: Element) => el.textContent!.trim().split(/\s+/).length;
    for (const h of screen.getAllByRole("heading", { level: 2 })) expect(words(h)).toBeLessThanOrEqual(7);
    for (const p of document.querySelectorAll(".lp-sub, .lp-line")) expect(words(p)).toBeLessThanOrEqual(14);
  });

  it("says plainly when the takes and the board can't be read", async () => {
    open({});
    expect(await screen.findByText("Public takes are unavailable right now.")).toBeTruthy();
    expect(screen.getByText("The board is unavailable right now.")).toBeTruthy();
  });

  it("says it's loading before the takes and the board answer", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    render(<App path="/" />);
    expect(screen.getByText("Loading public takes…")).toBeTruthy();
    expect(screen.getByText("Loading the board…")).toBeTruthy();
  });

  it("shows the live group proof: public takes, the crew's standings and its receipts", async () => {
    const receipt = {
      beliefId: "gold", shortHash: "g0ld9a2b", memberName: "maya", quote: "gold rips this month", status: "stamped" as const,
      explorerUrl: null, beliefAt: take.createdAt - 3_600_000, url: "/r/g0ld9a2b",
    };
    open({
      "GET /api/takes": { takes: [take] },
      "GET /api/groups/demo-harbor-crew/board": board({
        leaderboard: [{ name: "sam", pnlLabel: "+$5.58", pnlDirection: "up", volumeLabel: "$20", openCount: 1, closedCount: 1, hitRatePct: 100, beliefsLogged: 2 }],
        receipts: [receipt],
      }),
    });
    const group = screen.getByRole("region", { name: "Proactive in your group chats too." });
    expect((await within(group).findByRole("link", { name: /btc rips to 110k/ })).getAttribute("href")).toBe("/t/btc-take");
    expect(within(group).getByText("@satsstacker · X · just now")).toBeTruthy();
    expect(within(group).getByRole("heading", { name: "harbor crew" })).toBeTruthy();
    expect(within(group).getByText("+$5.58").classList.contains("tone-gain")).toBe(true);
    expect(within(group).getByRole("link", { name: /gold rips this month/ }).getAttribute("href")).toBe("/r/g0ld9a2b");
    expect(within(group).getByText("maya · stamped on Solana · #g0ld9a")).toBeTruthy();
    expect(within(group).getByRole("link", { name: "See the full board" }).getAttribute("href")).toBe("/g/demo-harbor-crew");
  });

  it("builds a portfolio from a belief: holdings, weights, what was left out, the payoff and the receipt", async () => {
    const { user, posts } = open({ "GET /api/takes": { takes: [] }, "POST /api/portfolio/build": portfolio });
    const studio = screen.getByRole("region", { name: "portfolio studio" });
    await user.click(within(studio).getByRole("button", { name: portfolio.thesis }));
    expect((within(studio).getByLabelText("your belief") as HTMLTextAreaElement).value).toBe(portfolio.thesis);
    expect(posts()).toEqual([]);

    await user.click(within(studio).getByRole("button", { name: "Build" }));
    expect(posts()).toEqual([["/api/portfolio/build", { belief: portfolio.thesis, amountUsd: 20 }]]);
    const tiles = await within(studio).findByRole("list", { name: "proposed holdings" });
    expect(within(tiles).getAllByRole("listitem").map((li) => li.querySelector(".pf-venue")!.textContent)).toEqual([
      "SOL · Jupiter Spot", "JUP · Jupiter Spot", "NVDA · Phoenix 1x",
    ]);
    expect(within(studio).getByRole("heading", { name: portfolio.name })).toBeTruthy();
    expect(within(tiles).getByText("34% · $6.80")).toBeTruthy();
    expect(within(tiles).getByText("Base Solana L1 asset held spot in wallet.")).toBeTruthy();
    expect(within(studio).getByText("TSLA")).toBeTruthy();
    expect(within(studio).getByText("you asked to leave it out.")).toBeTruthy();
    expect(within(studio).getByText(portfolio.coverage)).toBeTruthy();
    expect(within(studio).getByRole("link", { name: "Receipt" }).getAttribute("href")).toBe("/r/btc-receipt");
    expect(within(studio).getByRole("link", { name: "Open the card" }).getAttribute("href")).toBe("/t/btc-take");
    expect(within(studio).getByText("max loss $20")).toBeTruthy();
    // The $15 minimum leaves $20 and up; a bigger amount rescales the rows and the payoff without asking again.
    await user.click(within(studio).getByRole("radio", { name: "$50" }));
    expect(within(tiles).getByText("34% · $17")).toBeTruthy();
    expect(within(studio).getByText("max loss $50")).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  it("builds on Enter, and lifts the amount to a minimum above it", async () => {
    const { user, posts } = open({ "GET /api/takes": { takes: [] }, "POST /api/portfolio/build": { ...portfolio, minCallUsd: 40 } });
    await user.type(screen.getByLabelText("your belief"), "AI infra + Solana DeFi, no TSLA{Enter}");
    expect(posts()).toEqual([["/api/portfolio/build", { belief: "AI infra + Solana DeFi, no TSLA", amountUsd: 20 }]]);
    await screen.findByRole("list", { name: "proposed holdings" });
    expect(screen.getByRole("radio", { name: "$50" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "$20" }).hasAttribute("disabled")).toBe(true);
  });

  it("falls back to pricing the belief as one take when the server has no portfolio route", async () => {
    const { user, posts } = open({
      "GET /api/takes": { takes: [] },
      "POST /api/portfolio/build": { status: 404, json: { error: "not found" } },
      "POST /api/takes": take,
    });
    await user.type(screen.getByLabelText("your belief"), take.quote);
    await user.click(screen.getByRole("button", { name: "Build" }));
    const tiles = await screen.findByRole("list", { name: "proposed holdings" });
    expect(posts()).toEqual([
      ["/api/portfolio/build", { belief: take.quote, amountUsd: 20 }],
      ["/api/takes", { text: take.quote, source: "web" }],
    ]);
    // $20 splits $15 perp / $5 kicker, as size.ts does.
    expect(within(tiles).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "BTC · Phoenix 1x75% · $15gains as btc rises.",
      "YES · btc above $110,000" + "25% · $5pays $1 a contract above $110k.",
    ]);
  });

  it("refuses a too-short belief without asking, and says the server's refusal", async () => {
    const { user, posts } = open({ "GET /api/takes": { takes: [] }, "POST /api/portfolio/build": { status: 429, json: { error: "the studio's busy. try again in a minute." } } });
    await user.type(screen.getByLabelText("your belief"), "ai");
    await user.click(screen.getByRole("button", { name: "Build" }));
    expect(screen.getByRole("alert").textContent).toBe("a belief is 3 to 280 characters.");
    expect(posts()).toEqual([]);
    await user.type(screen.getByLabelText("your belief"), " rips");
    await user.click(screen.getByRole("button", { name: "Build" }));
    expect((await screen.findByRole("alert")).textContent).toBe("the studio's busy. try again in a minute.");
  });
});

describe("legs as tickers", () => {
  it("names each venue the way the sheets print it", () => {
    expect(legTicker({ kind: "spot", symbol: "sol", side: "long" })).toBe("SOL→SPOT");
    expect(legTicker({ kind: "perp", symbol: "NVDA", side: "long" })).toBe("NVDA→1X");
    expect(legTicker({ kind: "perp", symbol: "TSLA", side: "short" })).toBe("TSLA→1X S");
    expect(legTicker({ kind: "event", symbol: "FED-DEC", side: "yes" })).toBe("FED→YES");
    expect(legDetail({ kind: "spot" })).toBe("jupiter · spot");
  });

  it("names each leg as a holding the way the dashboard prints it", () => {
    expect(legName({ kind: "spot", symbol: "sol", side: "long" })).toBe("SOL · Spot");
    expect(legName({ kind: "perp", symbol: "NVDA", side: "long" })).toBe("NVDA · 1x Long");
    expect(legName({ kind: "perp", symbol: "TSLA", side: "short" })).toBe("TSLA · 1x Short");
    expect(legName({ kind: "event", symbol: "FED-DEC", side: "yes" })).toBe("FED · Yes");
    expect(legName({ kind: "event", symbol: "FED-DEC", side: "no" })).toBe("FED · No");
  });
});

describe("payoff math", () => {

  it("splits a perp and its kicker the way size.ts does", () => {
    expect(legShares(take, 10)).toEqual([5, 5]);
    expect(legShares(take, 20)).toEqual([15, 5]);
    expect(legShares(take, 50)).toEqual([37.5, 12.5]);
    expect(legShares(take, 100)).toEqual([75, 25]);
  });

  it("rescales the curve exactly at the preview and per leg below it", () => {
    const at20 = curveAt(take, 20);
    expect(at20).toEqual(take.payoff!.curve);
    const at10 = curveAt(take, 10)!;
    if (at10.kind !== "moves" || take.payoff!.curve.kind !== "moves") throw new Error("expected a moves curve");
    // At $10 the perp has $5 (not $7.50), so a 40% loss on it is $2, plus the whole $5 event.
    expect(pnlAt(at10.points, -40)).toBeCloseTo(-7, 2);
  });

  it("keeps the breakeven label inside the plot, ending it at the line when it would run off the right edge", () => {
    // Room past the line, as on desktop: it starts 8px past the line, even with nothing to spare.
    expect(breakevenLabelLeft({ left: 466, right: 467 }, 120, 658)).toBe(475);
    expect(breakevenLabelLeft({ left: 229, right: 230 }, 120, 358)).toBe(238);
    // A phone: past the line it would run off the edge, so it ends 8px before the line.
    expect(breakevenLabelLeft({ left: 254, right: 255 }, 120, 358)).toBe(126);
    // No room on either side: it starts at the plot's left edge.
    expect(breakevenLabelLeft({ left: 100, right: 101 }, 120, 200)).toBe(0);
  });

  it("prints signed money with an arrow and a true minus", () => {
    expect(signedUsd(10.4)).toEqual({ text: "▲ +$10.40", tone: "gain" });
    expect(signedUsd(-6)).toEqual({ text: "▼ −$6.00", tone: "loss" });
    expect(signedUsd(0)).toEqual({ text: "$0.00", tone: "flat" });
  });
});
