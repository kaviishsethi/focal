import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import { PortfolioStudio } from "../src/components/PortfolioBuild.tsx";
import { legDetail, legName, legTicker } from "../src/lib/cards.ts";
import { breakevenLabelLeft, curveAt, legShares, pnlAt, signedUsd } from "../src/lib/payoff.ts";
import type { PortfolioBuildResponse, PublicTakeResponse } from "../src/public-api.ts";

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
  name: "Rate-cut AI & crypto",
  thesis: "rate cuts send money back into ai and crypto this year, no memes",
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

type Route = unknown | { status: number; json: unknown };

/** A fetch that answers `METHOD url` from `routes` ({ status, json } for a refusal) and fails the network otherwise. */
function stubFetch(routes: Record<string, Route>) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const route = routes[`${init?.method ?? "GET"} ${url}`];
    if (route === undefined) throw new TypeError("network down");
    const refused = typeof route === "object" && route !== null && "status" in route ? (route as { status: number; json: unknown }) : null;
    return new Response(JSON.stringify(refused ? refused.json : route), { status: refused?.status ?? 200 });
  });
  vi.stubGlobal("fetch", fetch);
  const posts = () => fetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([url, init]) => [url, JSON.parse(String(init!.body))]);
  return { fetch, posts };
}

function openLanding() {
  const { fetch } = stubFetch({});
  const user = userEvent.setup();
  render(<App path="/" />);
  return { user, fetch };
}

function openStudio(routes: Record<string, Route>) {
  const { posts } = stubFetch(routes);
  const user = userEvent.setup();
  render(<PortfolioStudio />);
  return { user, posts };
}

const words = (el: Element) => el.textContent!.trim().split(/\s+/).length;

describe("landing page", () => {
  it("lays out six bands under the shared nav, and asks the network for nothing", () => {
    const { fetch } = openLanding();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Invest and manage money by text.");
    expect(document.querySelector(".lp-lead")!.textContent).toBe(
      "Turn beliefs into portfolios, buy or short stocks and crypto, run 24/7 analyst agents, and split bills—right in iMessage.",
    );
    const nav = screen.getByRole("navigation", { name: "main" });
    expect(within(nav).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["focal", "/"], ["Dashboard", "/dashboard"], ["Access", "/access"], ["Text focal", "/setup"],
    ]);
    const hero = screen.getByRole("region", { name: "Invest and manage money by text." });
    expect(within(hero).getByRole("link", { name: "Text focal" }).getAttribute("href")).toBe("/setup");
    // The dashboard is already in the nav and the footer; the hero's second action explains instead.
    expect(within(hero).getByRole("link", { name: "See how it works ↓" }).getAttribute("href")).toBe("#how");
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "It watches the market. And texts you first.",
      "Stocks, crypto, and live odds. One wallet.",
      "Every dollar approved by you. Never a cent more.",
      "Your investing life, one text away.",
    ]);
    // Band 2's pillars: analysts first, then beliefs into portfolios, then everyday money.
    expect(screen.getAllByRole("heading", { level: 3 }).slice(0, 3).map((h) => h.textContent)).toEqual([
      "Your own AI analysts", "Beliefs into portfolios", "Everyday money, handled",
    ]);
    const ribbon = within(screen.getByRole("list", { name: "What focal does" }));
    expect(ribbon.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Turn a belief into a portfolio", "Buy or short NVDA", "Hold SOL outright", "Make focal your NVDA analyst",
      "Ping if SOL drops below $190", "Split dinner 4 ways", "You confirm every dollar",
    ]);
    // The close: Text focal, with the dashboard a quiet link beside it.
    const close = screen.getByRole("region", { name: "Your investing life, one text away." });
    expect(within(close).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Text focal", "/setup"], ["Open dashboard →", "/dashboard"],
    ]);
    // An investing app: no betting or poker words anywhere on the page.
    expect(document.body.textContent).not.toMatch(/\b(fold|folds|fade|faded|bet|bets|calling it|group call)\b/i);
    // The footer: the lockup, the three routes, the one disclaimer, and nothing repeated from the page.
    const footer = screen.getByRole("contentinfo");
    expect(within(screen.getByRole("navigation", { name: "site" })).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Dashboard", "/dashboard"], ["Setup", "/setup"], ["Access", "/access"],
    ]);
    expect(within(footer).getByText("focal is software, not a broker or investment adviser. Illustrative figures on this page.")).toBeTruthy();
    expect(within(footer).getByText("© 2026 focal")).toBeTruthy();
    expect(within(footer).queryByText(/Venues|Safety|Jupiter|proactive/)).toBeNull();
    // No retired routes or names, no loading or empty stubs, and nothing fetched.
    expect(document.querySelectorAll('a[href^="/demo"]')).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/harbor|demo|Loading|Public takes/i);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the marketing copy short", () => {
    openLanding();
    expect(words(screen.getByRole("heading", { level: 1 }))).toBeLessThanOrEqual(6);
    expect(words(document.querySelector(".lp-lead")!)).toBeLessThanOrEqual(22);
    for (const h of screen.getAllByRole("heading", { level: 2 })) expect(words(h)).toBeLessThanOrEqual(12);
  });

  it("opens the stage on a whole Invest scene, in focal's own words", () => {
    openLanding();
    const tabs = within(screen.getByRole("tablist", { name: "scenes" })).getAllByRole("tab");
    expect(tabs.map((t) => [t.textContent, t.getAttribute("aria-selected")])).toEqual([
      ["Invest", "true"], ["Agents", "false"], ["Markets", "false"], ["Split", "false"],
    ]);
    const thread = screen.getByRole("log", { name: "Invest: an iMessage thread with focal" });
    // Every thread opens on Messages' centred service-and-time line.
    expect(thread.querySelector(".msg-time")!.textContent).toBe("iMessage · Today 9:02 AM");
    expect(within(thread).getByText("rate cuts send money back into ai and crypto this year, no memes")).toBeTruthy();
    expect(within(thread).getAllByText("33.3%")).toHaveLength(3);
    expect(within(thread).getByText("NVDA · Long 1x")).toBeTruthy();
    expect(within(thread).getByRole("img", { name: "equal weights: two spot holdings and one 1x perp" })).toBeTruthy();
    expect(within(thread).getByText("skipped memecoins.")).toBeTruthy();
    // Typing the amount is the confirmation: no tapback on a trade.
    expect(within(thread).getByText("invest 100")).toBeTruthy();
    expect(within(thread).queryByRole("img", { name: "thumbs up" })).toBeNull();
    // The fill's dots sit under its bubble, where Messages says "Delivered", never inside a grey bubble.
    const filled = within(thread).getByText("filled. $99.82 invested across 3 assets.");
    expect(filled.querySelector(".dots")).toBeNull();
    expect(filled.closest("li")!.querySelector(".msg-receipt")!.textContent).toBe("3 assets filled");
    expect(document.body.textContent).not.toContain("👍 on the readback");
  });

  it("switches scenes from the tabs and the arrow keys", async () => {
    const { user } = openLanding();
    await user.click(screen.getByRole("tab", { name: "Split" }));
    const split = screen.getByRole("log", { name: "Split: an iMessage thread with focal" });
    expect(within(split).getByText("$84 for dinner, 4 ways: dev, maya, sam, jo. $21 each. dev, 👍 if that's right.")).toBeTruthy();
    expect(within(split).getByText("maya, $21 to dev from your focal wallet. 👍 to send.")).toBeTruthy();
    expect(within(split).getAllByRole("img", { name: "thumbs up" })).toHaveLength(2);
    expect(within(split).getByText("paid $21 to dev. maya's square with dev.")).toBeTruthy();

    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Markets" }));
    const markets = screen.getByRole("log", { name: "Markets: an iMessage thread with focal" });
    expect(within(markets).getByText("Fed cuts in December")).toBeTruthy();
    expect(within(markets).getByRole("img", { name: "62 in 100 odds" })).toBeTruthy();
    expect(within(markets).getByText("min $5 · invest 20")).toBeTruthy();
    expect(within(markets).getByText("filled. yes on fed cuts in december $20.")).toBeTruthy();
    expect(within(markets).queryByRole("img", { name: "thumbs up" })).toBeNull();

    await user.keyboard("{ArrowLeft}");
    const agents = screen.getByRole("log", { name: "Agents: an iMessage thread with focal" });
    expect(within(agents).getByText("nvidia analyst — nvda is up 12% since entry (+$3.99).")).toBeTruthy();
    expect(within(agents).getByText("$103.81")).toBeTruthy();
    expect(within(agents).getByText("reply close to exit.")).toBeTruthy();
  });

  it("marks the day's two check-ins on the horizon and reads each one back", async () => {
    const { user } = openLanding();
    const day = screen.getByRole("figure", { name: "An example day with focal" });
    // The chart and the check-in agree: NVDA, 12% since entry, the same line the Agents scene sends.
    expect(within(day).getByText("NVDA since entry")).toBeTruthy();
    expect(within(day).getByText("nvidia analyst — nvda is up 12% since entry (+$3.99).")).toBeTruthy();
    expect(within(day).getByRole("button", { name: "+12% move check-in 2:18 PM" })).toBeTruthy();
    expect(within(day).getByText("Quiet hours")).toBeTruthy();
    expect(within(day).getByText("11 PM – 9 AM")).toBeTruthy();
    await user.click(within(day).getByRole("button", { name: "Event settled 6:04 PM" }));
    expect(within(day).getByRole("button", { name: "Event settled 6:04 PM" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(day).getByText("25 bps decrease resolved yes. sam +$5.00.")).toBeTruthy();
  });

  it("shows what focal can't do beside a still picture of the Access switch, which links to the real one", () => {
    openLanding();
    const guard = screen.getByRole("region", { name: "Every dollar approved by you. Never a cent more." });
    expect(within(within(guard).getByRole("list", { name: "How a trade goes through" })).getAllByRole("heading").map((h) => h.textContent)).toEqual([
      "focal builds the trade", "You confirm the amount", "Your wallet enforces the cap", "Settled to your wallet",
    ]);
    const cant = within(guard).getByText("Never places a trade you didn’t confirm.").closest("ul")!;
    expect(within(cant).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Never places a trade you didn’t confirm.",
      "Never spends a cent past the amount you set.",
      "Never sends money to an address pasted in chat.",
      "Never pays a friend without your thumbs-up approval.",
    ]);
    // The payment claim is made once, and no emoji draws it.
    expect(guard.textContent!.match(/pays a friend|Pay a friend|Paying a friend/gi)).toHaveLength(1);
    expect(guard.textContent).not.toContain("👍");
    // The preview pauses nothing: no switch to press, just the real control behind the link.
    expect(within(guard).queryByRole("switch")).toBeNull();
    expect(within(guard).getByText("focal can sign")).toBeTruthy();
    expect(within(guard).getByRole("link", { name: "Manage in Access →" }).getAttribute("href")).toBe("/access");
  });

  it("draws the three ways to invest in the same dot language", () => {
    openLanding();
    const venues = screen.getByRole("region", { name: "Stocks, crypto, and live odds. One wallet." });
    expect(within(venues).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Own crypto outright", "Go long or short", "Invest in real-world odds",
    ]);
    const art = venues.querySelectorAll("svg.venue-dots");
    expect(art).toHaveLength(3);
    // One dot size everywhere.
    expect(new Set([...venues.querySelectorAll("svg.venue-dots circle")].map((c) => c.getAttribute("r")))).toEqual(new Set(["3"]));
    expect(within(venues).getByRole("img", { name: "Example: 62 in 100 odds" }).querySelectorAll("circle.dot-on")).toHaveLength(62);
    expect([...venues.querySelectorAll(".venue-fact")].map((n) => n.textContent)).toEqual([
      "10 tokens settled spot on-chain.", "Up to 20x isolated margin.", "Pays $1 or $0 at settlement.",
    ]);
  });
});

describe("Build studio", () => {
  it("builds a portfolio from a belief: holdings, weights, what was left out, the payoff and the receipt", async () => {
    const { user, posts } = openStudio({ "POST /api/portfolio/build": portfolio });
    const studio = screen.getByRole("region", { name: "portfolio studio" });
    // Nothing built yet: the empty state is a few beliefs to start from, not a sentence about what appears.
    expect(within(within(studio).getByRole("list", { name: "ideas" })).getAllByRole("button")).toHaveLength(3);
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
    const { user, posts } = openStudio({ "POST /api/portfolio/build": { ...portfolio, minCallUsd: 40 } });
    await user.type(screen.getByLabelText("your belief"), "AI infra + Solana DeFi, no TSLA{Enter}");
    expect(posts()).toEqual([["/api/portfolio/build", { belief: "AI infra + Solana DeFi, no TSLA", amountUsd: 20 }]]);
    await screen.findByRole("list", { name: "proposed holdings" });
    expect(screen.getByRole("radio", { name: "$50" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "$20" }).hasAttribute("disabled")).toBe(true);
  });

  it("falls back to pricing the belief as one take when the server has no portfolio route", async () => {
    const { user, posts } = openStudio({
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
    const { user, posts } = openStudio({ "POST /api/portfolio/build": { status: 429, json: { error: "the studio's busy. try again in a minute." } } });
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
