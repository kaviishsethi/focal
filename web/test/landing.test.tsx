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
  it("lays out seven bands under the glass nav, and asks the network for nothing", () => {
    const { fetch } = openLanding();
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("One contact for all your money.");
    // The accent half is the serif italic, and every word rises on its own.
    expect(h1.querySelector("em.serif-accent")!.textContent).toBe("all your money.");
    expect(h1.querySelectorAll(".kw")).toHaveLength(6);
    // The lead names both apps and both kinds of chat, and its noun follows the stage (Invest first).
    expect(document.querySelector(".lp-lead")!.textContent).toBe(
      "focal lives in iMessage and Telegram, in DMs and group chats. One text away from your RWAs & perps.",
    );
    const nav = screen.getByRole("navigation", { name: "main" });
    expect(within(nav).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["focal", "/"], ["How it works", "/#how"], ["Markets", "/#venues"], ["Security", "/#security"], ["Dashboard", "/dashboard"], ["Text focal", "/setup"],
    ]);
    // While the hero's key is on screen, the nav's rests as dark glass: one lit key in view.
    expect(within(nav).getByRole("link", { name: "Text focal" }).classList.contains("btn-nav-quiet")).toBe(true);
    const hero = screen.getByRole("region", { name: "One contact for all your money." });
    // One primary action above the fold, one label site-wide.
    expect(within(hero).getAllByRole("link", { name: "Text focal" })).toHaveLength(1);
    expect(within(hero).getByRole("link", { name: "Text focal" }).getAttribute("href")).toBe("/setup");
    expect(within(hero).getByRole("link", { name: "See how it works ↓" }).getAttribute("href")).toBe("#how");
    // The living field sits behind the hero as decoration, and the stage is its core.
    expect(hero.querySelector("canvas.aperture")!.getAttribute("aria-hidden")).toBe("true");
    expect(hero.querySelector("[data-aperture-anchor]")!.classList.contains("stage")).toBe(true);
    expect(document.querySelectorAll(".film-grain")).toHaveLength(1);
    // Four h2s, each with exactly one serif accent word.
    const h2s = screen.getAllByRole("heading", { level: 2 });
    expect(h2s.map((h) => h.textContent)).toEqual([
      "It watches the market. And texts you first.",
      "RWAs, perps, and prediction markets. One wallet.",
      "Every dollar approved by you. Never a cent more.",
      "Where conviction comes into focus.",
    ]);
    expect(h2s.map((h) => [...h.querySelectorAll(".serif-accent")].map((e) => e.textContent))).toEqual([["first."], ["prediction markets."], ["you."], ["focus."]]);
    // Band 3's pillars are the page's first h3s.
    expect(screen.getAllByRole("heading", { level: 3 }).slice(0, 3).map((h) => h.textContent)).toEqual([
      "Your own AI analysts", "Beliefs into portfolios", "Everyday money, handled",
    ]);
    const ribbon = within(screen.getByRole("list", { name: "What focal does" }));
    expect(ribbon.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Trade RWAs: NVDA, TSLA, gold & FX", "Long or short perps (up to 20x)", "Prediction markets at live odds", "Hold SOL & spot crypto on-chain",
      "24/7 NVDA analyst agent", "Group calls with receipts", "Confirm every dollar",
    ]);
    const close = screen.getByRole("region", { name: "Where conviction comes into focus." });
    expect(within(close).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Text focal", "/setup"], ["Open dashboard →", "/dashboard"],
    ]);
    // An investing app, told straight: no betting or poker words, and none of the vanity a competitor leans on.
    const text = document.body.textContent!;
    expect(text).not.toMatch(/\b(fold|folds|bet|bets|betting|wager|gamble)\b/i);
    expect(text).not.toMatch(/trusted by|testimonial|\bAUM\b|connected balances|\b\d[\d,.]*\s?[kKmM]?\+?\s(users|members|customers)\b|raised \$/i);
    // The footer: four columns, the account routes as the site nav, the one disclaimer.
    const footer = screen.getByRole("contentinfo");
    expect(within(screen.getByRole("navigation", { name: "site" })).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Dashboard", "/dashboard"], ["Setup", "/setup"], ["Access", "/access"],
    ]);
    expect(within(screen.getByRole("navigation", { name: "product" })).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/#how", "/#venues", "/#security"]);
    expect(within(footer).getByText("focal is software, not a broker or investment adviser. Illustrative figures on this page.")).toBeTruthy();
    expect(within(footer).getByText("© 2026 focal")).toBeTruthy();
    expect(within(footer).queryByText(/Venues|Jupiter|proactive/)).toBeNull();
    expect(footer.querySelector("canvas.ft-wordmark")!.getAttribute("aria-hidden")).toBe("true");
    // No retired routes or names, no loading or empty stubs, and nothing fetched.
    expect(document.querySelectorAll('a[href^="/demo"]')).toHaveLength(0);
    expect(text).not.toMatch(/harbor|demo|Loading|Public takes/i);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the marketing copy short", () => {
    openLanding();
    expect(words(screen.getByRole("heading", { level: 1 }))).toBeLessThanOrEqual(6);
    expect(words(document.querySelector(".lp-lead")!)).toBeLessThanOrEqual(20);
    for (const h of screen.getAllByRole("heading", { level: 2 })) expect(words(h)).toBeLessThanOrEqual(12);
  });

  it("opens the stage on the Invest belief and its whole portfolio, with the confirm waiting for the visitor", () => {
    openLanding();
    const tabs = within(screen.getByRole("tablist", { name: "scenes" })).getAllByRole("tab");
    expect(tabs.map((t) => [t.textContent, t.getAttribute("aria-selected")])).toEqual([
      ["Invest", "true"], ["Analysts", "false"], ["Group call", "false"], ["Split", "false"],
    ]);
    const thread = screen.getByRole("log", { name: "Invest: an iMessage thread with focal" });
    expect(thread.querySelector(".msg-time")!.textContent).toBe("iMessage · Today 9:02 AM");
    expect(within(thread).getByText("ai stocks, gold, and sol stay bid on rate cuts, no memes")).toBeTruthy();
    expect(within(thread).getByText("Rate-cut RWAs & SOL")).toBeTruthy();
    expect(within(thread).getAllByText("33.3%")).toHaveLength(3);
    expect(within(thread).getByText("NVDA · RWA Perp 1x")).toBeTruthy();
    expect(within(thread).getByRole("img", { name: "equal weights: two 1x RWA perps and one spot holding" })).toBeTruthy();
    expect(within(thread).getByText("skipped memecoins.")).toBeTruthy();
    expect(within(thread).getByText("min $15 · invest 100")).toBeTruthy();
    // The visitor's move waits in the composer, not yet in the thread: no fill, no receipt, nothing to replay.
    expect(screen.getByRole("button", { name: "invest 100" })).toBeTruthy();
    expect(within(thread).queryByText("invest 100")).toBeNull();
    expect(within(thread).queryByText("filled. $99.82 invested across 3 assets.")).toBeNull();
    expect(thread.querySelector(".receipt")).toBeNull();
    expect(screen.queryByRole("button", { name: "Replay" })).toBeNull();
  });

  it("hands the visitor the confirm: invest 100 lands the fill and prints the receipt", async () => {
    const { user } = openLanding();
    const thread = screen.getByRole("log", { name: "Invest: an iMessage thread with focal" });
    await user.click(screen.getByRole("button", { name: "invest 100" }));
    // Typing the amount is the confirmation: it goes out as the visitor's own bubble, and there's no tapback on a trade.
    expect(within(thread).getByText("invest 100").closest("li")!.classList.contains("msg-out")).toBe(true);
    expect(within(thread).queryByRole("img", { name: "thumbs up" })).toBeNull();
    // The fill's dots sit under its bubble, where Messages says "Delivered"; then the receipt prints.
    const filled = within(thread).getByText("filled. $99.82 invested across 3 assets.");
    expect(filled.querySelector(".dots")).toBeNull();
    expect(filled.closest("li")!.querySelector(".msg-receipt")!.textContent).toBe("3 assets filled");
    const receipt = thread.querySelector(".receipt") as HTMLElement;
    expect(within(receipt).getByText("$99.82")).toBeTruthy();
    expect(within(receipt).getByText("verify on solscan ↗")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "invest 100" })).toBeNull();
    // A finished scene with a confirm offers it again, back at the visitor's move.
    await user.click(screen.getByRole("button", { name: "Replay" }));
    expect(screen.getByRole("button", { name: "invest 100" })).toBeTruthy();
    expect(thread.querySelector(".receipt")).toBeNull();
  });

  it("prices the group's call as live odds: sam invests, dev fades, both on the board", async () => {
    const { user } = openLanding();
    await user.click(screen.getByRole("tab", { name: "Group call" }));
    const group = screen.getByRole("log", { name: "Group call: an iMessage thread with focal" });
    expect(within(group).getByText("fed cuts in december, calling it")).toBeTruthy();
    expect(within(group).getByText("no shot")).toBeTruthy();
    expect(within(group).getByText("priced that on solana if anyone wants in.")).toBeTruthy();
    expect(within(group).getByText("Fed cuts in December")).toBeTruthy();
    expect(within(group).getByRole("img", { name: "62 in 100 odds" })).toBeTruthy();
    expect(within(group).getByText("min $5 · invest 20 · fade 20")).toBeTruthy();
    // The lead's noun follows the stage.
    expect(document.querySelector(".lp-lead")!.textContent).toContain("One text away from your prediction markets.");
    await user.click(screen.getByRole("button", { name: "invest 20" }));
    expect(within(group).getByText("filled. yes on fed cuts in december $20.")).toBeTruthy();
    expect(within(group).getByText("fade 20")).toBeTruthy();
    expect(within(group).getByText("filled. no on fed cuts in december $20. sam's in on yes, dev faded it for $20. both sides are on the board.")).toBeTruthy();
    expect(within(group.querySelector(".receipt") as HTMLElement).getByText("$40.00")).toBeTruthy();
  });

  it("settles the split on the visitor's thumbs-up, and moves between scenes with the arrow keys", async () => {
    const { user } = openLanding();
    await user.click(screen.getByRole("tab", { name: "Split" }));
    const split = screen.getByRole("log", { name: "Split: an iMessage thread with focal" });
    expect(within(split).getByText("$84 for dinner, 4 ways: dev, maya, sam, jo. $21 each. dev, 👍 if that's right.")).toBeTruthy();
    expect(within(split).getByText("sam, $21 to dev from your focal wallet. 👍 to send.")).toBeTruthy();
    // dev's 👍 on the split is there; sam's on the payment is the visitor's to give.
    expect(within(split).getAllByRole("img", { name: "thumbs up" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "👍 Send $21" }));
    expect(within(split).getAllByRole("img", { name: "thumbs up" })).toHaveLength(2);
    expect(within(split).getByText("paid. $21 usdc, sam to dev, on chain. sam's square with dev.")).toBeTruthy();
    expect(document.querySelector(".lp-lead")!.textContent).toContain("your group tabs.");

    await user.click(screen.getByRole("tab", { name: "Split" }));
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Group call" }));
    await user.keyboard("{ArrowLeft}");
    const analysts = screen.getByRole("log", { name: "Analysts: an iMessage thread with focal" });
    expect(within(analysts).getByText("nvidia analyst — nvda is up 12% since entry (+$3.99).")).toBeTruthy();
    expect(within(analysts).getByText("$103.81")).toBeTruthy();
    expect(within(analysts).getByText("reply close to exit.")).toBeTruthy();
    expect(document.querySelector(".lp-lead")!.textContent).toContain("your 24/7 analysts.");
  });

  it("marks the day's two check-ins on the radar, dated as example data, and reads each one back", async () => {
    const { user } = openLanding();
    const day = screen.getByRole("figure", { name: "An example day with focal" });
    expect(within(day).getByText("NVDA since entry")).toBeTruthy();
    expect(within(day).getByText("Example data · 7 Dec 2026")).toBeTruthy();
    expect(within(day).getByText("nvidia analyst — nvda is up 12% since entry (+$3.99).")).toBeTruthy();
    expect(within(day).getByRole("button", { name: "+12% move check-in 2:18 PM" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(day).getByText("Quiet hours")).toBeTruthy();
    expect(within(day).getByText("11 PM – 9 AM")).toBeTruthy();
    await user.click(within(day).getByRole("button", { name: "Event settled 6:04 PM" }));
    expect(within(day).getByRole("button", { name: "Event settled 6:04 PM" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(day).getByText("25 bps decrease resolved yes. sam +$5.00.")).toBeTruthy();
  });

  it("makes the three venues working instruments, with honest leverage", async () => {
    const { user } = openLanding();
    const venues = screen.getByRole("region", { name: "RWAs, perps, and prediction markets. One wallet." });
    expect(within(venues).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Trade RWAs & perps", "Trade prediction markets", "Plus spot crypto",
    ]);
    expect([...venues.querySelectorAll(".venue-fact")].map((n) => n.textContent)).toEqual([
      "1x by default, up to 20x isolated where the market allows (stocks up to 10x).",
      "Pays $1 or $0 at settlement.",
      "10 curated tokens settled spot on-chain.",
    ]);
    expect(within(venues).getByText("Example data · 7 Dec 2026. Live quotes in chat.")).toBeTruthy();

    // Spot scrubs by day from the keyboard, ending on today's example price.
    const sol = within(venues).getByRole("slider", { name: "SOL price by day" });
    expect(sol.getAttribute("aria-valuetext")).toBe("Dec 7: $184.60");
    sol.focus();
    await user.keyboard("{Home}");
    expect(sol.getAttribute("aria-valuetext")).toBe("Nov 7: $162.40");

    // Leverage grows the exposure; the max loss never moves.
    const lev = within(venues).getByRole("radiogroup", { name: "leverage preview" });
    expect(within(lev).getAllByRole("radio").map((r) => r.textContent)).toEqual(["1x", "2x", "5x", "10x", "20x"]);
    expect(within(lev).getByRole("radio", { name: "1x" }).getAttribute("aria-checked")).toBe("true");
    const perp = lev.closest("article")!;
    expect(perp.querySelector(".vi-exposure")!.textContent).toBe("$20");
    await user.click(within(lev).getByRole("radio", { name: "20x" }));
    expect(perp.querySelector(".vi-exposure")!.textContent).toBe("$400");
    expect(perp.querySelector(".vi-locked")!.textContent).toBe("$20.00");

    // The odds matrix holds 62 YES dots; choosing NO shows its own payout.
    const matrix = within(venues).getByRole("img", { name: "Example: 62 in 100 odds" });
    expect(matrix.querySelectorAll("circle")).toHaveLength(100);
    expect(matrix.querySelectorAll("circle.dot-yes")).toHaveLength(62);
    const odds = matrix.closest("article")!;
    expect(odds.querySelector(".vi-payout")!.textContent).toBe("$20 → $32.26 if YES");
    await user.click(within(odds).getByRole("radio", { name: "NO 38¢" }));
    expect(odds.querySelector(".vi-payout")!.textContent).toBe("$20 → $52.63 if NO");
    expect(matrix.querySelectorAll("circle.dot-lit")).toHaveLength(38);

    // Each card opens a short how-it-works.
    const more = within(perp).getByRole("button", { name: "How it works" });
    await user.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
  });

  it("runs the policy check, says what focal can't do, and pauses the page from the Access preview", async () => {
    const { user } = openLanding();
    const guard = screen.getByRole("region", { name: "Every dollar approved by you. Never a cent more." });
    const check = within(guard).getByRole("group", { name: "Policy check" });
    expect([...check.querySelectorAll("li")].map((li) => [li.querySelector(".vault-what")!.textContent, li.querySelector(".vault-status")!.textContent])).toEqual([
      ["Venue allowlisted (Jupiter · Phoenix)", "✓ verified"],
      ["Amount ≤ what you typed ($100.00)", "✓ enforced"],
      ["Non-custodial Privy policy active", "✓ signed"],
      ["Solana on-chain receipt stamped", "✓ settled · $99.82"],
    ]);
    expect(within(check).getByText("4 of 4 passed")).toBeTruthy();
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
    // The switch is real here, and says what it does: it pauses the page's motion, not a wallet.
    const toggle = within(guard).getByRole("switch", { name: "focal can sign" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(within(guard).getByText("Active")).toBeTruthy();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(within(guard).getByText("Paused (preview)")).toBeTruthy();
    expect(document.querySelector(".lp")!.hasAttribute("data-paused")).toBe(true);
    await user.click(toggle);
    expect(document.querySelector(".lp")!.hasAttribute("data-paused")).toBe(false);
    expect(within(guard).getByRole("link", { name: "Manage in Access →" }).getAttribute("href")).toBe("/access");
  });

  it("keeps the motion honest: rolled figures read settled, pulses mark only what changed, and nothing rests dimmed", async () => {
    const { user } = openLanding();
    // Without motion (as here) the page stands still and whole: no parallax on the stage, no comet on the chart.
    expect((document.querySelector(".lp-stage-depth") as HTMLElement).style.transform).toBe("");
    const day = screen.getByRole("figure", { name: "An example day with focal" });
    expect(day.querySelector(".day-comet")).toBeNull();

    // The receipt prints row by row: each row knows its place, the total and the foot after the three legs.
    await user.click(screen.getByRole("button", { name: "invest 100" }));
    const receipt = screen.getByRole("log", { name: /^Invest:/ }).querySelector(".receipt") as HTMLElement;
    const rows = receipt.querySelectorAll<HTMLElement>(".receipt-head, .receipt-line, .receipt-total, .receipt-foot");
    expect([...rows].map((r) => r.style.getPropertyValue("--row"))).toEqual(["0", "1", "2", "3", "4", "5"]);

    // The active check-in's sonar is for the eye only, and the notification holds one line at a time.
    expect(day.querySelector(".day-pulse")!.getAttribute("aria-hidden")).toBe("true");
    await user.click(within(day).getByRole("button", { name: "Event settled 6:04 PM" }));
    expect(day.querySelectorAll(".day-note")).toHaveLength(1);

    // Leverage up: the exposure rolls to its new figure (the leaving one is an attribute, never text) and the locked
    // max loss pulses its guard. Stepping down guards nothing new; stepping up again pulses again.
    const lev = screen.getByRole("radiogroup", { name: "leverage preview" });
    const perp = lev.closest("article")!;
    const lock = perp.querySelector(".vi-lock")!;
    expect(lock.hasAttribute("data-guard")).toBe(false);
    await user.click(within(lev).getByRole("radio", { name: "20x" }));
    expect(perp.querySelector(".vi-exposure")!.textContent).toBe("$400");
    const leaving = perp.querySelector(".vi-exposure .vi-roll-out")!;
    expect([leaving.getAttribute("data-v"), leaving.getAttribute("aria-hidden"), leaving.textContent]).toEqual(["$20", "true", ""]);
    expect(lock.getAttribute("data-guard")).toBe("1");
    expect(lock.querySelector(".vi-lock-ring")!.getAttribute("aria-hidden")).toBe("true");
    expect(perp.querySelector(".vi-locked")!.textContent).toBe("$20.00");
    await user.click(within(lev).getByRole("radio", { name: "5x" }));
    expect(lock.getAttribute("data-guard")).toBe("1");
    await user.click(within(lev).getByRole("radio", { name: "10x" }));
    expect(lock.getAttribute("data-guard")).toBe("2");

    // A change of side runs one ripple across the odds, and the payout rolls to a figure that reads whole.
    const matrix = screen.getByRole("img", { name: "Example: 62 in 100 odds" });
    const odds = matrix.closest("article")!;
    expect(matrix.hasAttribute("data-ripple")).toBe(false);
    await user.click(within(odds).getByRole("radio", { name: "NO 38¢" }));
    expect(matrix.getAttribute("data-ripple")).toBe("a");
    expect(odds.querySelector(".vi-payout")!.textContent).toBe("$20 → $52.63 if NO");

    // Each flip of the switch ripples its status pill once; none on first paint.
    const toggle = screen.getByRole("switch", { name: "focal can sign" });
    const badge = toggle.closest(".access")!.querySelector(".access-badge")!;
    expect(badge.querySelector(".access-ripple")).toBeNull();
    await user.click(toggle);
    expect(badge.querySelector(".access-ripple")!.getAttribute("aria-hidden")).toBe("true");
    expect(badge.textContent).toBe("Paused (preview)");
    await user.click(toggle);

    // The close's lens: a 72-tick barrel and a dashed outer ring, each on its own spin, resting while not on screen.
    const close = screen.getByRole("region", { name: "Where conviction comes into focus." });
    expect(close.querySelectorAll(".lp-ring-cw line")).toHaveLength(72);
    expect(close.querySelectorAll(".lp-ring-ccw circle")).toHaveLength(1);
    expect(close.querySelector(".lp-rings")!.hasAttribute("data-spin")).toBe(false);

    // After all of that, nothing on the page holds an inline opacity below full.
    const dimmed = [...document.querySelectorAll<HTMLElement>(".lp *")].filter((el) => el.style.opacity !== "" && Number(el.style.opacity) < 1);
    expect(dimmed).toHaveLength(0);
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
