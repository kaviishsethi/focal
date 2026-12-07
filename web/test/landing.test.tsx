import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import { legDetail, legTicker } from "../src/lib/cards.ts";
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
  it("lays out the editorial sheet: rails, the eye, the pitch and its two ways in", async () => {
    const { fetch } = open({ "GET /api/takes": { takes: [] }, "GET /api/groups/demo-harbor-crew/board": board() });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Where beliefs become Solana portfolios.");
    // jsdom has no canvas: the eye is the SVG drawing, still one image.
    expect(screen.getByRole("img", { name: "the bluff eye" }).tagName.toLowerCase()).toBe("svg");
    expect(screen.getByRole("link", { name: "Text Bluff in iMessage" }).getAttribute("href")).toBe("/setup");
    expect(screen.getByRole("link", { name: "Open Dashboard" }).getAttribute("href")).toBe("/dashboard");
    expect(screen.getByRole("link", { name: "Text Bluff" }).getAttribute("href")).toBe("/setup");
    const tree = screen.getByRole("navigation", { name: "site" });
    expect(["Dashboard", "Setup Wallet", "Signer Access"].map((name) => within(tree).getByRole("link", { name }).getAttribute("href"))).toEqual([
      "/dashboard", "/setup", "/access",
    ]);
    expect(within(tree).queryByRole("link", { name: "Jupiter Spot" })).toBeNull();
    expect(screen.getByText("Spot, Perps, Events")).toBeTruthy();
    expect(await screen.findByText("No public takes yet.")).toBeTruthy();
    expect(screen.getByText("No receipts yet.")).toBeTruthy();
    expect(screen.getByText("No one’s on the board yet.")).toBeTruthy();
    expect(screen.getByText("Holdings, weights, what was left out and why will appear here.")).toBeTruthy();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/groups/demo-harbor-crew/board", "/api/takes"]);
  });

  it("says plainly when the takes and the board can't be read", async () => {
    open({});
    expect(await screen.findByText("Public takes are unavailable right now.")).toBeTruthy();
    expect(screen.getByText("The group board is unavailable right now.")).toBeTruthy();
    expect(screen.getByText("Receipts are unavailable right now.")).toBeTruthy();
  });

  it("lists public takes and the group's proof, and threads both into recent receipts, newest first", async () => {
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
    const proof = screen.getByRole("region", { name: "Every take leaves a receipt." });
    expect((await within(proof).findByRole("link", { name: /btc rips to 110k/ })).getAttribute("href")).toBe("/t/btc-take");
    expect(within(proof).getByText("@satsstacker · x · just now · BTC→1X · BTC→YES")).toBeTruthy();
    expect(within(proof).getByText("+$5.58").classList.contains("tone-gain")).toBe(true);
    expect(within(proof).getByRole("link", { name: /gold rips this month/ }).getAttribute("href")).toBe("/r/g0ld9a2b");
    expect(within(proof).getByText("maya · #g0ld9a · stamped on Solana")).toBeTruthy();

    const log = screen.getByRole("region", { name: "Recent receipts" });
    const items = within(log).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector(".ed-log-tag")!.textContent)).toEqual(["x · #btc-", "group · #g0ld"]);
    expect(items[0]!.classList.contains("ed-now")).toBe(true);
    expect(within(items[1]!).getByText("1h ago")).toBeTruthy();
  });

  it("builds a portfolio from a belief: holdings, weights, what was left out, the payoff and the receipt", async () => {
    const { user, posts } = open({ "GET /api/takes": { takes: [] }, "POST /api/portfolio/build": portfolio });
    await user.click(screen.getByRole("button", { name: portfolio.thesis }));
    expect((screen.getByLabelText("your belief") as HTMLTextAreaElement).value).toBe(portfolio.thesis);
    expect(posts()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Build portfolio" }));
    expect(posts()).toEqual([["/api/portfolio/build", { belief: portfolio.thesis, amountUsd: 20 }]]);
    const studio = screen.getByRole("region", { name: "Say what you believe. Bluff researches the holdings." });
    const tiles = await within(studio).findByRole("list", { name: "proposed holdings" });
    expect(within(tiles).getAllByRole("listitem").map((li) => li.querySelector(".pf-venue")!.textContent)).toEqual([
      "SOL · Jupiter Spot", "JUP · Jupiter Spot", "NVDA · Phoenix 1x",
    ]);
    expect(within(tiles).getByText("34% · $6.80")).toBeTruthy();
    expect(within(tiles).getByText("Base Solana L1 asset held spot in wallet.")).toBeTruthy();
    expect(within(studio).getByText("TSLA")).toBeTruthy();
    expect(within(studio).getByText("you asked to leave it out.")).toBeTruthy();
    expect(within(studio).getByText(portfolio.coverage)).toBeTruthy();
    expect(within(studio).getByRole("link", { name: "Receipt" }).getAttribute("href")).toBe("/r/btc-receipt");
    expect(within(studio).getByRole("link", { name: "Open the card" }).getAttribute("href")).toBe("/t/btc-take");
    expect(within(studio).getByText("max loss $20")).toBeTruthy();
    // The $15 minimum leaves $20 and up; a bigger amount rescales the tiles and the payoff without asking again.
    await user.click(within(studio).getByRole("radio", { name: "$50" }));
    expect(within(tiles).getByText("34% · $17")).toBeTruthy();
    expect(within(studio).getByText("max loss $50")).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  it("falls back to pricing the belief as one take when the server has no portfolio route", async () => {
    const { user, posts } = open({
      "GET /api/takes": { takes: [] },
      "POST /api/portfolio/build": { status: 404, json: { error: "not found" } },
      "POST /api/takes": take,
    });
    await user.type(screen.getByLabelText("your belief"), take.quote);
    await user.click(screen.getByRole("button", { name: "Build portfolio" }));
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
    await user.click(screen.getByRole("button", { name: "Build portfolio" }));
    expect(screen.getByRole("alert").textContent).toBe("a belief is 3 to 280 characters.");
    expect(posts()).toEqual([]);
    await user.type(screen.getByLabelText("your belief"), " rips");
    await user.click(screen.getByRole("button", { name: "Build portfolio" }));
    expect((await screen.findByRole("alert")).textContent).toBe("the studio's busy. try again in a minute.");
  });

  it("builds a belief from the /belief composer into the studio", async () => {
    const { user, posts } = open({ "GET /api/takes": { takes: [] }, "POST /api/portfolio/build": portfolio });
    await user.type(screen.getByLabelText("belief"), "AI infra + Solana DeFi, no TSLA{Enter}");
    expect(posts()).toEqual([["/api/portfolio/build", { belief: "AI infra + Solana DeFi, no TSLA", amountUsd: 20 }]]);
    expect(await screen.findByText("SOL 34% · JUP 33% · NVDA 33%")).toBeTruthy();
    expect(screen.getByRole("link", { name: "see it in the studio ↓" }).getAttribute("href")).toBe("#ed-studio");
    expect((screen.getByLabelText("your belief") as HTMLTextAreaElement).value).toBe("AI infra + Solana DeFi, no TSLA");
    expect(screen.getByRole("list", { name: "proposed holdings" })).toBeTruthy();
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
