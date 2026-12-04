// /dashboard and /t/:id against a stubbed server: the demo account's summary, filtering, the payoff, a fold with its
// read-back, a call on an open card, and a public take acted on into the demo dashboard.
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import type {
  DashboardOpenCard,
  DashboardPosition,
  DashboardSummaryResponse,
  GuardVerificationResponse,
  PayoffView,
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
  groupId: "demo-harbor-crew",
  groupLabel: "harbor crew",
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
  groupId: "demo-harbor-crew",
  groupLabel: "harbor crew",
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
    mode: "demo",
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
        id: "s1", kind: "position", side: "call", source: "imessage", groupLabel: "harbor crew", quote: "btc 100k this month",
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

function open(path: string, session?: Session) {
  const user = userEvent.setup();
  const app = <App path={path} />;
  render(session ? <SessionContext.Provider value={session}>{app}</SessionContext.Provider> : app);
  return user;
}

describe("/dashboard", () => {
  it("opens the demo account straight into the numbers, with no sign-in wall", async () => {
    const seen = server({ "GET /api/dashboard/demo/summary": () => ({ json: summary() }) });
    open("/dashboard");
    expect(await screen.findByText("$124")).toBeTruthy();
    expect(screen.getByText(".80")).toBeTruthy();
    expect(screen.getByText("▲ +$14.20")).toBeTruthy();
    expect(screen.getByText("62%")).toBeTruthy();
    expect(screen.getByText("demo signer. bluff plays your calls on the sandbox.")).toBeTruthy();
    expect(screen.getByText(/demo account\. no real money\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "sign in" }).getAttribute("href")).toBe("/setup");
    expect(screen.getByRole("link", { name: "chat playground" }).getAttribute("href")).toBe("/demo");
    expect(screen.getByRole("link", { name: "group board" }).getAttribute("href")).toBe("/g/demo-harbor-crew");
    expect(within(screen.getByRole("radiogroup", { name: "section" })).getAllByRole("radio").map((r) => r.textContent)).toEqual([
      "active 2",
      "rivalries 1",
      "open cards 1",
      "history 1",
    ]);
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["GET /api/dashboard/demo/summary"]);
    expect(seen[0]!.auth).toBeNull();
    // Both open positions, with their signed P&L.
    expect(screen.getByText("▲ +$4.20")).toBeTruthy();
    expect(screen.getByText("▼ −$1.10")).toBeTruthy();
  });

  it("filters positions by source", async () => {
    server({ "GET /api/dashboard/demo/summary": () => ({ json: summary() }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const sources = screen.getByRole("radiogroup", { name: "source" });
    // Only sources with something in this section: no empty web or x tab.
    expect(within(sources).getAllByRole("radio").map((r) => r.textContent)).toEqual(["all 2", "imessage 1", "telegram 1"]);

    await user.click(within(sources).getByRole("radio", { name: "telegram 1" }));
    expect(screen.queryByText(/“lol jensen's cooking/)).toBeNull();
    expect(screen.getByText(/“fed cuts in december/)).toBeTruthy();

    await user.click(within(sources).getByRole("radio", { name: "imessage 1" }));
    expect(screen.getByText(/“lol jensen's cooking/)).toBeTruthy();
    expect(screen.queryByText(/“fed cuts in december/)).toBeNull();

    await user.click(within(sources).getByRole("radio", { name: "all 2" }));
    expect(screen.getByText(/“fed cuts in december/)).toBeTruthy();
  });

  it("hides the source filter when everything comes from one source", async () => {
    server({ "GET /api/dashboard/demo/summary": () => ({ json: summary({ positions: [nvda], openCards: [], settled: [] }) }) });
    open("/dashboard");
    await screen.findByText("$124");
    expect(screen.queryByRole("radiogroup", { name: "source" })).toBeNull();
    expect(screen.getByText(/“lol jensen's cooking/)).toBeTruthy();
  });

  it("connects a browser wallet and reads its mainnet balance", async () => {
    const address = "7xKqAbCdEfGhJkLmNpQrStUvWxYz23456789abc3fP2";
    const disconnect = vi.fn(async () => undefined);
    vi.stubGlobal("solflare", { isSolflare: true, publicKey: null, connect: async () => ({ publicKey: { toString: () => address } }), disconnect });
    const seen = server({
      "GET /api/dashboard/demo/summary": () => ({ json: summary() }),
      [`GET /api/wallet/balance?address=${address}`]: () => ({
        json: { address, cluster: "mainnet-beta", solBalance: 1.23456, usdcBalance: 412, rpcHost: "ny.rpc.orbitflare.com" },
      }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("button", { name: "connect wallet" }));
    expect(await screen.findByText("1.2346 sol")).toBeTruthy();
    expect(screen.getByText("$412.00 usdc")).toBeTruthy();
    expect(screen.getByText("ny.rpc.orbitflare.com · mainnet-beta")).toBeTruthy();
    expect(screen.getByText("7xKq…3fP2")).toBeTruthy();
    expect(seen.some((s) => s.url === `/api/wallet/balance?address=${address}`)).toBe(true);

    await user.click(screen.getByRole("button", { name: "disconnect" }));
    expect(disconnect).toHaveBeenCalled();
    expect(screen.queryByText("1.2346 sol")).toBeNull();
    expect(screen.getByRole("button", { name: "connect wallet" })).toBeTruthy();
  });

  it("says where to get a wallet when the browser has none", async () => {
    server({ "GET /api/dashboard/demo/summary": () => ({ json: summary() }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("button", { name: "connect wallet" }));
    expect(screen.getByText(/no solana wallet in this browser/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "solflare" }).getAttribute("href")).toBe("https://solflare.com");
  });

  it("expands a position into its legs, its payoff scrubber and its receipt", async () => {
    server({ "GET /api/dashboard/demo/summary": () => ({ json: summary() }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    const row = screen.getByRole("button", { name: /^call “lol jensen's/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await user.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("$15.00 · $182.40 → $190.10")).toBeTruthy();
    // The server's dash for an unreadable mark is said in words.
    expect(screen.getByText("$5.00 · 44¢ → no mark yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: "the receipt" }).getAttribute("href")).toBe("/r/rcpt-nvda");
    expect(screen.getByRole("link", { name: "solscan ↗" }).getAttribute("href")).toBe("https://solscan.io/tx/abc");

    const slider = screen.getByRole("slider", { name: "payoff by price move" });
    expect(screen.getByText("max loss $20")).toBeTruthy();
    slider.focus();
    await user.keyboard("{End}");
    expect(slider.getAttribute("aria-valuenow")).toBe("60");
    expect(slider.getAttribute("aria-valuetext")).toBe("if it moves 60% your way: ▲ +$26.00");
  });

  it("folds only after reading the dollar figure back, then shows the new summary", async () => {
    const afterFold = summary({ positions: [fed], metrics: { ...summary().metrics, openCount: 1 } });
    const seen = server({
      "GET /api/dashboard/demo/summary": () => ({ json: summary() }),
      "POST /api/dashboard/demo/fold": () => ({ json: { realizedPnlUsd: 4.2, pnlDirection: "up", message: "folded. +$4.20 back to you.", summary: afterFold } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("button", { name: /^fold “lol jensen's/ }));
    expect(screen.getByText("fold for ~$24.20?")).toBeTruthy();
    expect(seen.some((s) => s.method === "POST")).toBe(false);

    // Cancel puts the fold button back, and nothing moved.
    await user.click(screen.getByRole("button", { name: "cancel" }));
    expect(screen.queryByText("fold for ~$24.20?")).toBeNull();

    await user.click(screen.getByRole("button", { name: /^fold “lol jensen's/ }));
    await user.click(screen.getByRole("button", { name: "confirm fold" }));
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "folded. +$4.20 back to you.");
    const fold = seen.find((s) => s.method === "POST")!;
    expect(fold.url).toBe("/api/dashboard/demo/fold");
    expect(fold.body).toEqual({ positionId: "41", confirm: true });
    expect(screen.queryByText(/“lol jensen's cooking/)).toBeNull();
  });

  it("says a refused fold inline, next to the row", async () => {
    server({
      "GET /api/dashboard/demo/summary": () => ({ json: summary() }),
      "POST /api/dashboard/demo/fold": () => ({ status: 409, json: { error: "that one's already folded." } }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("button", { name: /^fold “lol jensen's/ }));
    await user.click(screen.getByRole("button", { name: "confirm fold" }));
    expect((await screen.findByRole("alert")).textContent).toBe("that one's already folded.");
    expect(screen.getByText(/“lol jensen's cooking/)).toBeTruthy();
  });

  it("calls an open card at a chosen amount and moves it into active", async () => {
    const called: DashboardPosition = { ...nvda, id: "43", offerId: "card-sol", cardOfferId: "card-sol", source: "web", quote: solCard.quote, amountUsd: 50, pnlUsd: 0, pnlPct: 0 };
    const seen = server({
      "GET /api/dashboard/demo/summary": () => ({ json: summary() }),
      "POST /api/dashboard/demo/action": () => ({
        json: { positionId: "43", message: "👀 in. long sol $37.50 · yes on sol above $240 $12.50", summary: summary({ openCards: [], positions: [nvda, fed, called] }) },
      }),
    });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("radio", { name: "open cards 1" }));
    expect(screen.getByText("“lowkey think sol pumps this week”")).toBeTruthy();

    // Under the minimum is refused before anything is sent.
    await user.type(screen.getByLabelText("other amount"), "5");
    await user.click(screen.getByRole("button", { name: "call $5" }));
    expect(screen.getByRole("alert").textContent).toBe("$5 is under the minimum for this one. call 7 or more.");

    await user.click(within(screen.getByRole("radiogroup", { name: "amount" })).getByRole("radio", { name: "$50" }));
    await user.click(within(screen.getByRole("radiogroup", { name: "legs" })).getByRole("radio", { name: "drop event" }));
    expect(screen.getByRole("button", { name: "fade $50" }).hasAttribute("disabled")).toBe(true);
    await user.click(screen.getByRole("button", { name: "call $50" }));

    expect(await screen.findByText(/👀 in\. long sol/)).toBeTruthy();
    const action = seen.find((s) => s.method === "POST")!;
    expect(action.url).toBe("/api/dashboard/demo/action");
    expect(action.body).toEqual({ offerId: "card-sol", side: "call", amountUsd: 50, dropLeg: "event" });
    expect(screen.getByRole("radio", { name: "active 3" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: /^call “lowkey think sol/ })).toBeTruthy();
  });

  it("shows settled history on its own tab", async () => {
    server({ "GET /api/dashboard/demo/summary": () => ({ json: summary() }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("radio", { name: "history 1" }));
    expect(screen.getByText("call · right · fine. you called it.")).toBeTruthy();
    expect(screen.getByText("▲ +$6.40")).toBeTruthy();
    expect(screen.getByRole("link", { name: "receipt" }).getAttribute("href")).toBe("/r/rcpt-btc");
    expect(screen.queryByText("“lol jensen's cooking again”")).toBeNull();
  });

  it("gives rivalries their own tab: the take, the split, both sides and who's ahead", async () => {
    const settledFed = {
      offerId: "card-fed", quote: "fed cuts in december, lock it", subject: "25 bps decrease", leader: "faders" as const, settled: true, cardPngUrl: "/f.png",
      callers: [{ name: "dev", amountLabel: "$10", pnlLabel: "-$10" }], faders: [{ name: "sam", amountLabel: "$10", pnlLabel: "+$6.20" }, { name: "jo", amountLabel: "$5", pnlLabel: "+$3.10" }],
    };
    server({ "GET /api/dashboard/demo/summary": () => ({ json: summary({ rivalries: [...summary().rivalries, settledFed] }) }) });
    const user = open("/dashboard");
    await screen.findByText("$124");
    await user.click(screen.getByRole("radio", { name: "rivalries 2" }));
    // A rivalry spans sources, so there's no source filter on this tab.
    expect(screen.queryByRole("radiogroup", { name: "source" })).toBeNull();
    const [nvdaRival, fedRival] = screen.getAllByRole("listitem").filter((li) => li.classList.contains("db-rival"));
    expect(within(nvdaRival!).getByText("“lol jensen's cooking again”")).toBeTruthy();
    expect(nvdaRival!.querySelector(".db-rival-line")!.textContent).toBe("nvda · live · callers ahead");
    expect(within(nvdaRival!).getByRole("img", { name: "1 called, 1 faded" })).toBeTruthy();
    expect(within(nvdaRival!).getByText("1 called · $20.00")).toBeTruthy();
    expect(within(nvdaRival!).getByText("1 faded · $10.00")).toBeTruthy();
    expect(within(nvdaRival!).getByText("sam (you)")).toBeTruthy();
    expect(within(nvdaRival!).getByText("maya")).toBeTruthy();
    expect(within(nvdaRival!).getByText("▲ +$4.20")).toBeTruthy();
    expect(within(nvdaRival!).getByText("▼ −$2.10")).toBeTruthy();

    expect(fedRival!.querySelector(".db-rival-line")!.textContent).toBe("25 bps decrease · settled · faders won");
    expect(within(fedRival!).getByRole("img", { name: "1 called, 2 faded" })).toBeTruthy();
    expect(within(fedRival!).getByText("2 faded · $15.00")).toBeTruthy();
    expect(within(fedRival!).getByText("▼ −$10")).toBeTruthy();
  });

  it("says who an active position is up against, from its card's live rivalry", async () => {
    // sam's fade on the fed card is up against dev, and behind; the nvda call is ahead of maya.
    const fedRival = {
      offerId: "card-fed", quote: "fed cuts in december, lock it", subject: "fed", leader: "callers" as const, settled: false, cardPngUrl: "/f.png",
      callers: [{ name: "dev", amountLabel: "$10", pnlLabel: "+$1.10" }], faders: [{ name: "sam", amountLabel: "$10", pnlLabel: "-$1.10" }],
    };
    server({ "GET /api/dashboard/demo/summary": () => ({ json: summary({ rivalries: [...summary().rivalries, fedRival] }) }) });
    open("/dashboard");
    await screen.findByText("$124");
    expect(screen.getByText("rivalry · you're ahead · against maya")).toBeTruthy();
    expect(screen.getByText("rivalry · you're behind · against dev")).toBeTruthy();
  });

  it("leaves the rivalry cue off a position nobody's on the other side of", async () => {
    server({ "GET /api/dashboard/demo/summary": () => ({ json: summary({ rivalries: [] }) }) });
    open("/dashboard");
    await screen.findByText("$124");
    expect(screen.queryByText(/^rivalry ·/)).toBeNull();
    expect(screen.getByRole("radio", { name: "rivalries 0" })).toBeTruthy();
  });

  it("reads a signed-in member's own account with their token, and switches to the demo account", async () => {
    const seen = server({
      "GET /api/dashboard/summary": () => ({ json: summary({ mode: "live", member: { ...summary().member, displayName: "kai", walletAddress: "7xKqAbCdEfGh3fP2", balanceUsd: 88 } }) }),
      "GET /api/dashboard/demo/summary": () => ({ json: summary() }),
    });
    const session: Session = {
      ready: true,
      address: "7xKqAbCdEfGh3fP2",
      signIn: async () => "7xKqAbCdEfGh3fP2",
      accessToken: async () => "token-1",
      addSigners: async () => undefined,
      removeSigners: async () => undefined,
      applePay: async () => undefined,
    };
    const user = open("/dashboard", session);
    expect(await screen.findByText("7xKq…3fP2 · $88.00 usdc")).toBeTruthy();
    expect(seen[0]).toMatchObject({ url: "/api/dashboard/summary", auth: "Bearer token-1" });
    expect(screen.queryByText(/demo account\. no real money\./)).toBeNull();

    await user.click(screen.getByRole("radio", { name: "demo account" }));
    expect(await screen.findByText(/demo account\. no real money\./)).toBeTruthy();
    expect(seen.at(-1)).toMatchObject({ url: "/api/dashboard/demo/summary", auth: null });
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
  it("renders the card, rescales the payoff by amount and calls into the demo dashboard", async () => {
    const seen = server({
      "GET /api/takes/tk1": () => ({ json: take }),
      "POST /api/takes/tk1/act": () => ({ json: { takeId: "tk1", positionId: "7", message: "👀 in. long btc $37.50", summary: summary() } }),
    });
    const user = open("/t/tk1");
    expect(await screen.findByText("“btc rips to 110k by new year”")).toBeTruthy();
    expect(screen.getByText("bullish btc · by dec 31 · high")).toBeTruthy();
    expect(screen.getByRole("img", { name: "3 called, 1 faded" })).toBeTruthy();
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

    await user.click(screen.getByRole("button", { name: "call $50" }));
    const status = await screen.findByRole("status");
    expect(status.textContent).toMatch(/👀 in\. long btc \$37\.50/);
    expect(within(status).getByRole("link", { name: "view in dashboard" }).getAttribute("href")).toBe("/dashboard");
    expect(seen.find((s) => s.url === "/api/takes/tk1/act")?.body).toEqual({ side: "call", amountUsd: 50 });
    expect(screen.getByRole("img", { name: "4 called, 1 faded" })).toBeTruthy();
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
    expect(within(verify).getByText("bluff's guards would sign this.")).toBeTruthy();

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

  it("lets the landing studio call a live take and points at the dashboard", async () => {
    server({
      "GET /api/takes": () => ({ json: { takes: [take] } }),
      "POST /api/takes": () => ({ json: take }),
      "POST /api/takes/tk1/act": () => ({ json: { takeId: "tk1", positionId: "8", message: "👀 in.", summary: summary() } }),
    });
    const user = open("/");
    await user.type(screen.getByLabelText("your take"), "sol is cooked");
    await user.click(screen.getByRole("button", { name: "back it" }));
    expect(await screen.findByText(/demo, no real money/)).toBeTruthy();
    const studio = screen.getByRole("region", { name: "test a group chat take right now." });
    await user.click(within(studio).getByRole("button", { name: "call $20" }));
    const status = await screen.findByRole("status");
    expect(status.textContent).toMatch(/^👀 in\./);
    expect(within(status).getByRole("link", { name: "view in dashboard" }).getAttribute("href")).toBe("/dashboard");
  });

  it("says when a take doesn't exist", async () => {
    server({});
    open("/t/nope");
    expect(await screen.findByText("that take doesn't exist. links are forever, typos aren't.")).toBeTruthy();
  });
});
