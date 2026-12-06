import { webcrypto } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import { breakevenLabelLeft, curveAt, legShares, pnlAt, signedUsd } from "../src/lib/payoff.ts";
import type { PublicBoardResponse, PublicReceiptResponse, PublicTakeResponse } from "../src/public-api.ts";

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

function open(routes: Record<string, unknown>) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const json = routes[`${init?.method ?? "GET"} ${url}`];
    if (json === undefined) throw new TypeError("network down");
    return new Response(JSON.stringify(json));
  });
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(<App path="/" />);
  return { user, fetch };
}

describe("landing page", () => {
  it("offers setup and shows the labeled example and empty public takes without requesting ticker prices", async () => {
    const { fetch } = open({ "GET /api/takes": { takes: [] } });
    const nav = screen.getByRole("navigation", { name: "main" });
    expect(within(nav).getByRole("link", { name: "get bluff" }).getAttribute("href")).toBe("/setup");
    expect(within(nav).getByRole("link", { name: "dashboard" }).getAttribute("href")).toBe("/dashboard");
    expect(await screen.findByText("no public takes yet.")).toBeTruthy();
    expect(screen.getByText("modeled payoff · demo, no real money")).toBeTruthy();
    expect(screen.getByText("+$4.00").classList.contains("tone-gain")).toBe(true);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/groups/demo-harbor-crew/board", "/api/takes"]);
  });

  it("surfaces upstream failures and keeps sample data labeled", async () => {
    const { user } = open({});
    expect(await screen.findByText("public takes are unavailable right now.")).toBeTruthy();
    await user.type(screen.getByLabelText("your take"), take.quote);
    await user.click(screen.getByRole("button", { name: "price it" }));
    expect((await screen.findByRole("alert")).textContent).toBe("couldn't price that take. try again.");
    expect(screen.queryByRole("link", { name: "receipt" })).toBeNull();
    expect(screen.getByText("modeled payoff · demo, no real money")).toBeTruthy();
  });

  it("renders one link per public card and prices a preset only after form submission", async () => {
    const { user, fetch } = open({ "GET /api/takes": { takes: [take] }, "POST /api/takes": take });
    const openTakes = screen.getByRole("region", { name: "open takes." });
    expect((await within(openTakes).findByRole("link", { name: /btc rips to 110k/ })).getAttribute("href")).toBe("/t/btc-take");
    expect(within(openTakes).getAllByRole("link")).toHaveLength(1);
    expect(within(openTakes).queryByText("0 called")).toBeNull();
    await user.click(screen.getByRole("button", { name: "btc rips to 110k" }));
    expect((screen.getByLabelText("your take") as HTMLInputElement).value).toBe(take.quote);
    expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

    await user.click(screen.getByRole("button", { name: "price it" }));
    expect(fetch.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body).toBe(JSON.stringify({ text: take.quote, source: "web" }));
    const studio = screen.getByRole("region", { name: "type a take." });
    expect((await within(studio).findByRole("link", { name: "receipt" })).getAttribute("href")).toBe("/r/btc-receipt");
    expect(within(studio).getByText("max loss $20")).toBeTruthy();
    await user.click(within(studio).getByRole("radio", { name: "$50" }));
    expect(within(studio).getByText("max loss $50")).toBeTruthy();
    expect(within(studio).queryByRole("button", { name: /^(call|fade) / })).toBeNull();
  });

  it("lets visitors move through the chat and stops autoplay when they choose a step", async () => {
    const { user } = open({ "GET /api/takes": { takes: [] } });
    const chat = screen.getByRole("log", { name: "demo group chat" });
    const quote = "fed cuts rates in december, lock it";
    expect(within(chat).getByText(quote)).toBeTruthy();
    expect(screen.getByText(`“${quote}”`, { selector: ".lp-hero-quote" })).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "2. back it" }));
    expect(within(chat).getByText("call 10")).toBeTruthy();
    expect(within(chat).getByText(quote)).toBeTruthy();
    expect(screen.getByRole("button", { name: "play chat automatically" })).toBeTruthy();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByText(/25 bps cut\. sam ▲ \+\$5\.58, maya ▼ −\$10/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "fed cuts in dec" }));
    expect((screen.getByLabelText("your take") as HTMLInputElement).value).toBe(quote);
  });

  it("skips a receipt that repeats the latest all-talk quote", async () => {
    const quote = "gold rips this month";
    const board = {
      groupId: "demo-harbor-crew", groupLabel: "harbor crew", updatedAt: 0, cardPngUrl: "",
      leaderboard: [], rivalries: [],
      allTalk: [{ name: "dev", latestQuote: "lowkey think eth rips", latestAt: 0, beliefsLogged: 2, hitRatePct: 100 }],
      receipts: [
        { beliefId: "eth", shortHash: "eth", quote: "lowkey think eth rips", memberName: "dev", status: "local", explorerUrl: null, beliefAt: 0, url: "/r/eth" },
        { beliefId: "gold", shortHash: "gold", quote, memberName: "sam", status: "local", explorerUrl: null, beliefAt: 0, url: "/r/gold" },
      ],
    } satisfies PublicBoardResponse;
    const receipt = {
      beliefId: "gold", groupId: board.groupId, memberName: "sam", quote, kind: "price", subject: "gold", direction: "up",
      claim: null, stance: null, horizon: "this month", confidence: "high", beliefAt: 0, commitmentHash: "abcd",
      memoText: "", status: "local", signature: null, signerAddress: null, explorerUrl: null, stampedAt: null,
      hashValid: true, onChainVerified: null, canonicalPayloadJson: null, cardPngUrl: "",
    } satisfies PublicReceiptResponse;
    const { fetch } = open({ "GET /api/takes": { takes: [] }, "GET /api/groups/demo-harbor-crew/board": board, "GET /api/receipts/gold": receipt });
    expect((await screen.findByRole("link", { name: "open this receipt" })).getAttribute("href")).toBe("/r/gold");
    expect(screen.getByText(`“${quote}”`)).toBeTruthy();
    expect(fetch.mock.calls.some(([url]) => url === "/api/receipts/eth")).toBe(false);
  });

  it("only claims the sample hash is verified after checking its exact payload", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const { user } = open({ "GET /api/takes": { takes: [] } });
    const receipt = screen.getByRole("article", { name: "demo receipt" });
    expect(within(receipt).getByRole("status").textContent).toBe("demo · not stamped on solana");
    await user.click(within(receipt).getByRole("button", { name: "verify sha-256" }));
    expect(await within(receipt).findByText("hash verified · demo receipt")).toBeTruthy();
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
