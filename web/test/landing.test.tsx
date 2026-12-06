import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import { breakevenLabelLeft, curveAt, legShares, pnlAt, signedUsd } from "../src/lib/payoff.ts";
import type { LiveMarketsResponse, PublicTakeResponse } from "../src/public-api.ts";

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

const markets: LiveMarketsResponse = {
  asOf: Date.now(),
  source: "live",
  perpCount: 1,
  eventCount: 0,
  featuredPerps: [{ symbol: "BTC", name: "bitcoin", assetClass: "crypto", markUsd: 96_412.5, tickSize: 0.5, isolatedOnly: false }],
  featuredEvents: [],
  policySummary: { allowedPrograms: [], transferRulesCount: 0, systemTransferAllowed: false, maxLeverage: 1 },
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
  it("offers setup and shows an empty arena without loading any group data", async () => {
    const { fetch } = open({ "GET /api/takes": { takes: [] } });
    expect(screen.getByRole("link", { name: "set up Bluff" }).getAttribute("href")).toBe("/setup");
    expect(await screen.findByText("no public takes yet.")).toBeTruthy();
    expect(screen.queryByRole("article")).toBeNull();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/takes", "/api/markets/live"]);
  });

  it("shows outages without manufacturing a card or a price", async () => {
    const { user } = open({});
    expect(await screen.findByText("public takes are unavailable right now.")).toBeTruthy();
    await user.type(screen.getByLabelText("your take"), take.quote);
    await user.click(screen.getByRole("button", { name: "price it" }));
    expect((await screen.findByRole("alert")).textContent).toBe("couldn't price that take. try again.");
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.queryByRole("region", { name: "live solana prices" })).toBeNull();
  });

  it("loads submitted takes and prices a take only after form submission", async () => {
    const { user, fetch } = open({ "GET /api/takes": { takes: [take] }, "GET /api/markets/live": markets, "POST /api/takes": take });
    expect((await screen.findByRole("link", { name: "open the card" })).getAttribute("href")).toBe("/t/btc-take");
    await user.click(await screen.findByRole("button", { name: /BTC/ }));
    expect((screen.getByLabelText("your take") as HTMLInputElement).value).toBe("BTC keeps climbing this month");
    expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

    await user.click(screen.getByRole("button", { name: "price it" }));
    const studio = screen.getByRole("region", { name: "price a take." });
    expect((await within(studio).findByRole("link", { name: "receipt" })).getAttribute("href")).toBe("/r/btc-receipt");
    expect(within(studio).getByText("max loss $20")).toBeTruthy();
    await user.click(within(studio).getByRole("radio", { name: "$50" }));
    expect(within(studio).getByText("max loss $50")).toBeTruthy();
    expect(within(studio).queryByRole("button", { name: /^(call|fade) / })).toBeNull();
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
