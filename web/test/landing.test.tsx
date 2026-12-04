import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import { curveAt, legShares, pnlAt, signedUsd } from "../src/lib/payoff.ts";
import { sampleTake, type Take } from "../src/lib/takes-client.ts";
import type { LiveMarketsResponse, PublicBoardResponse } from "../src/public-api.ts";

/** No API behind the page: every /api/takes call fails like a static host would. */
function offline() {
  vi.stubGlobal("fetch", vi.fn(async () => {
    throw new TypeError("network down");
  }));
}

function renderLanding() {
  const user = userEvent.setup();
  render(<App path="/" />);
  return user;
}

describe("landing page", () => {
  it("renders the beats in order, the group game right under the stage", () => {
    offline();
    renderLanding();
    expect(screen.getByRole("heading", { level: 1, name: "put your money where your mouth is." })).toBeTruthy();
    const order = [
      "everyone talks. bluff keeps score.",
      "call it or fade it.",
      "test a group chat take right now.",
      "bluff never holds your money.",
      "every take leaves a receipt.",
    ];
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(order);
    for (const name of [
      "everyone talks. bluff keeps score.",
      "call it or fade it.",
      "test a group chat take right now.",
      "bluff never holds your money.",
      "every take leaves a receipt.",
    ]) {
      expect(screen.getByRole("heading", { level: 2, name })).toBeTruthy();
    }
    expect(screen.getAllByRole("link", { name: "try the live demo" })[0]!.getAttribute("href")).toBe("/demo");
    expect(screen.getByRole("link", { name: "open dashboard" }).getAttribute("href")).toBe("/dashboard");
  });

  it("opens the stage on the call and the fade, with the social lede", () => {
    offline();
    renderLanding();
    const stage = screen.getByRole("region", { name: "put your money where your mouth is." });
    expect(within(stage).getByText("back a friend's take in your group chat. fade them if they're wrong.")).toBeTruthy();
    const steps = within(stage).getByRole("radiogroup", { name: "walk through the chat" });
    expect(within(steps).getByRole("radio", { name: "3. call and fade" }).getAttribute("aria-checked")).toBe("true");
    const thread = within(stage).getByRole("log", { name: "sample group chat" });
    expect(within(thread).getByText("call 20")).toBeTruthy();
    expect(within(thread).getByText("fade 20")).toBeTruthy();
    expect(within(thread).getByText("sam's long, maya's short. settle it.")).toBeTruthy();
    // The filled ticket: both sides of the money and what it bought.
    expect(within(stage).getByRole("img", { name: "1 called, 1 faded" })).toBeTruthy();
    expect(within(stage).getByText("sam called $20")).toBeTruthy();
    expect(within(stage).getByText("maya faded $20")).toBeTruthy();
    expect(within(stage).getByText("long NVDA perp")).toBeTruthy();
    expect(within(stage).getByText("$15")).toBeTruthy();
    expect(within(stage).getByText("$5")).toBeTruthy();
  });

  it("prices a typed take offline as a labelled sample, with a payoff that rescales by amount", async () => {
    offline();
    const user = renderLanding();
    await user.type(screen.getByLabelText("your take"), "nvidia rips past 200");
    await user.click(screen.getByRole("button", { name: "back it" }));
    expect(await screen.findByText("“nvidia rips past 200”")).toBeTruthy();
    const studio = screen.getByRole("region", { name: "test a group chat take right now." });
    expect(within(studio).getByText("long nvda")).toBeTruthy();
    expect(screen.getByText(/sample prices\. bluff's server isn't reachable/)).toBeTruthy();

    const slider = screen.getByRole("slider", { name: "payoff by price move" });
    expect(slider.getAttribute("aria-valuenow")).toBe("20");
    expect(screen.getByText("max loss $20")).toBeTruthy();
    await user.click(within(screen.getByRole("radiogroup", { name: "amount" })).getByRole("radio", { name: "$50" }));
    expect(screen.getByRole("button", { name: "call $50" })).toBeTruthy();
    expect(screen.getByText("max loss $50")).toBeTruthy();

    // A sample isn't on the server, so it can't be called: an inline line says where to go instead.
    await user.click(screen.getByRole("button", { name: "call $50" }));
    expect(screen.getByRole("alert").textContent).toMatch(/sample/);
  });

  it("scrubs the payoff curve from the keyboard", async () => {
    offline();
    const user = renderLanding();
    const slider = screen.getByRole("slider", { name: "payoff by price move" });
    slider.focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(slider.getAttribute("aria-valuenow")).toBe("22");
    expect(slider.getAttribute("aria-valuetext")).toMatch(/^if btc rises 22%: (▲ \+|▼ −)\$/);
  });

  it("shows the guard's verdict for each transaction", async () => {
    offline();
    const user = renderLanding();
    const guard = screen.getByRole("group", { name: "try the guard" });
    expect(within(guard).getByText("allowed")).toBeTruthy();
    await user.click(within(guard).getByRole("radio", { name: "spend $20.01" }));
    expect(within(guard).getByText("refused")).toBeTruthy();
    expect(within(guard).getByText(/"over_amount"/)).toBeTruthy();
    await user.click(within(guard).getByRole("radio", { name: "send $1 USDC to bluff" }));
    expect(within(guard).getByText(/"token_instruction"/)).toBeTruthy();
  });

  it("uses the server's take and arena when the API answers", async () => {
    const live: Take = { ...sampleTake({ text: "sol is cooked", author: "anon", source: "web", now: Date.now(), id: "abc123" }) };
    const seen = liveServer({ arena: [{ ...live, callersCount: 3, fadersCount: 1 }], submitted: live });
    const user = renderLanding();
    expect((await screen.findByRole("link", { name: "open the card" })).getAttribute("href")).toBe("/t/abc123");
    await user.type(screen.getByLabelText("your take"), "sol is cooked");
    await user.click(screen.getByRole("button", { name: "back it" }));
    expect(await screen.findByText(/demo, no real money/)).toBeTruthy();
    expect(seen.filter((s) => s === "POST /api/takes")).toHaveLength(1);
  });

  it("replays the stage from the take, through the card, back to the call and fade", async () => {
    offline();
    const user = renderLanding();
    const stage = screen.getByRole("region", { name: "put your money where your mouth is." });
    const steps = within(stage).getByRole("radiogroup", { name: "walk through the chat" });

    await user.click(within(steps).getByRole("radio", { name: "1. the take" }));
    expect(within(stage).getByText("no money on it yet.")).toBeTruthy();
    expect(within(stage).queryByText("call 20")).toBeNull();

    await user.click(within(steps).getByRole("radio", { name: "2. the card" }));
    expect(within(stage).getByText("long nvda and a yes. call?")).toBeTruthy();
    expect(within(stage).getByRole("button", { name: "call $20" })).toBeTruthy();
    expect(within(stage).getByRole("button", { name: "fade $20" })).toBeTruthy();
    expect(within(stage).getByText("max loss $20 · sample card")).toBeTruthy();

    // Either side on the sample card plays the call and the fade.
    await user.click(within(stage).getByRole("button", { name: "fade $20" }));
    expect(within(steps).getByRole("radio", { name: "3. call and fade" }).getAttribute("aria-checked")).toBe("true");
    expect(within(stage).getByText("maya faded $20")).toBeTruthy();
  });

  it("shows the group game from the demo seed when the server can't be reached", () => {
    offline();
    renderLanding();
    const group = screen.getByRole("region", { name: "everyone talks. bluff keeps score." });
    expect(within(group).queryByText(/harbor crew · demo group/)).toBeNull();

    // The single interactive rivalry stage: the take, both sides by name and stake, and a price swing control.
    const clash = within(group).getByRole("region", { name: "jo calls, sam fades" });
    expect(within(clash).getByText("“btc hits 100k this month, easy”")).toBeTruthy();
    expect(within(clash).getByText("long btc · $19.63")).toBeTruthy();
    expect(within(clash).getByText("short btc · $19.63")).toBeTruthy();
    expect(within(clash).getByLabelText(/move btc price/)).toBeTruthy();
    expect(within(clash).getByRole("button", { name: /^(rally|dump) btc$/ })).toBeTruthy();

    // Bluff's verdicts: the smirk on a miss, the nod on a called shot.
    const roast = within(group).getByRole("figure", { name: "bluff calls out a bad take" });
    expect(within(roast).getByText("sam. you said tsla dumps. it's up 12%. good thing you didn't put a dollar on it.")).toBeTruthy();
    expect(within(roast).getByText(/all talk/)).toBeTruthy();
    expect(roast.querySelector("img")!.getAttribute("src")).toMatch(/smirk/);
    const credit = within(group).getByRole("figure", { name: "bluff credits a called shot" });
    expect(within(credit).getByText("sam. fine. you called it.")).toBeTruthy();
    expect(within(credit).getByText("sam ▲ +$5.58")).toBeTruthy();
    expect(within(credit).getByText(/maya ▼ −\$10/)).toBeTruthy();
    expect(credit.querySelector("img")!.getAttribute("src")).toMatch(/nod/);

    // The scoreboard, ranked by P&L, beside the all-talk board.
    const score = within(group).getByRole("list", { name: "scoreboard" });
    expect(within(score).getAllByRole("listitem").map((li) => li.querySelector(".lp-board-name")!.textContent)).toEqual(["sam", "maya", "jo"]);
    expect(within(score).getByText("▲ +$16.45")).toBeTruthy();
    expect(within(score).getByText("75% hit rate · $77.89 in")).toBeTruthy();
    const talk = within(group).getByRole("list", { name: "all talk" });
    expect(within(talk).getByText("dev")).toBeTruthy();
    expect(within(talk).getByText("“lowkey think eth rips this month”")).toBeTruthy();
    expect(within(talk).getByText("2 takes · 100% right")).toBeTruthy();
    expect(within(talk).getByText("$0")).toBeTruthy();

    expect(within(group).getByRole("link", { name: "see the full group board →" }).getAttribute("href")).toBe("/g/demo-harbor-crew");
    expect(within(group).getByRole("link", { name: "try the group chat" }).getAttribute("href")).toBe("/demo");
  });

  it("reads the group game from the demo board when the server answers", async () => {
    const seen = liveServer({ arena: [], submitted: sampleTake({ text: "x", author: "anon", source: "web", now: 0 }), board: liveBoard });
    renderLanding();
    const group = screen.getByRole("region", { name: "everyone talks. bluff keeps score." });
    const clash = await within(group).findByRole("region", { name: "maya, jo calls, dev fades" });
    expect(seen).toContain("GET /api/groups/demo-harbor-crew/board");
    expect(within(clash).getByText("“sol flips eth by friday”")).toBeTruthy();
    expect(within(clash).getByText("long sol · $30")).toBeTruthy();
    expect(within(clash).getByText("short sol · $10")).toBeTruthy();
    const score = within(group).getByRole("list", { name: "scoreboard" });
    expect(within(score).getAllByRole("listitem")).toHaveLength(1);
    expect(within(score).getByText("▲ +$3.00")).toBeTruthy();
    // No settled win on this board, so no nod; the all-talk board says nobody's on it.
    expect(within(group).queryByRole("figure", { name: "bluff credits a called shot" })).toBeNull();
    expect(within(group).getByText("everyone's put money on it. for now.")).toBeTruthy();
  });

  it("shows the live markets strip, and a ticker prices a take in the studio", async () => {
    const nvda: Take = { ...sampleTake({ text: "NVDA keeps climbing this month", author: "anon", source: "web", now: Date.now(), id: "nv1" }) };
    const seen = liveServer({ arena: [], submitted: nvda });
    const user = renderLanding();
    const strip = await screen.findByRole("region", { name: "214 phoenix perps · 38 jupiter markets" });
    expect(within(strip).getByText("live solana prices")).toBeTruthy();
    expect(within(strip).getAllByRole("button").map((b) => b.textContent)).toEqual(["NVDA$182.40", "BTC$96,413", "SOL$212.30"]);
    expect(within(strip).getByText("yes 42¢")).toBeTruthy();

    await user.click(within(strip).getByRole("button", { name: /NVDA/ }));
    expect(await screen.findByText(/live prices\. demo, no real money\./)).toBeTruthy();
    expect((screen.getByLabelText("your take") as HTMLInputElement).value).toBe("NVDA keeps climbing this month");
    expect(seen).toContain("POST /api/takes");
  });

  it("opens the studio on a take the server already priced, without writing one", async () => {
    const curated: Take = { ...sampleTake({ text: "btc hits 100k this month, easy", author: "@satsstacker", source: "x", now: Date.now(), id: "c1", callers: 14, faders: 6 }), demo: true };
    const seen = liveServer({ arena: [curated], submitted: curated });
    renderLanding();
    const studio = screen.getByRole("region", { name: "test a group chat take right now." });
    expect(await within(studio).findByText("“btc hits 100k this month, easy”")).toBeTruthy();
    expect(within(studio).getByText(/live prices\. demo, no real money\./)).toBeTruthy();
    expect(within(studio).getByText("@satsstacker")).toBeTruthy();
    expect(screen.getByLabelText("your take").getAttribute("placeholder")).toBe("say something you believe, or paste an x.com link");
    expect(seen).not.toContain("POST /api/takes");

    // The arena shows the seeded counts, labelled demo.
    const arena = screen.getByRole("region", { name: "call it or fade it." });
    expect(within(arena).getByRole("img", { name: "14 called, 6 faded" })).toBeTruthy();
    expect(within(arena).getByText(/· demo$/)).toBeTruthy();
  });

  it("binds the safety beat to the server's signing policy without repeating itself", async () => {
    liveServer({ arena: [], submitted: sampleTake({ text: "x", author: "anon", source: "web", now: 0 }) });
    renderLanding();
    const safety = screen.getByRole("region", { name: "bluff never holds your money." });
    expect((await within(safety).findByText("transfer rules")).textContent).toBe("0 transfer rules");
    expect(within(safety).getByText("allowed programs").textContent).toBe("3 allowed programs");
    expect(within(safety).getByText("max leverage").textContent).toBe("1x max leverage");
    expect(within(safety).getByText("phoenix, ember, jupiter prediction. nothing else.")).toBeTruthy();
    expect(within(safety).getByText("ai reads, code trades")).toBeTruthy();
  });

  it("keeps em dashes out of the page's copy", () => {
    offline();
    renderLanding();
    expect(document.body.textContent).not.toContain("—");
  });
});

const markets: LiveMarketsResponse = {
  asOf: Date.now(),
  source: "live",
  perpCount: 214,
  eventCount: 38,
  featuredPerps: [
    { symbol: "NVDA", name: "nvidia", assetClass: "equity", markUsd: 182.4, tickSize: 0.01, isolatedOnly: true },
    { symbol: "BTC", name: "bitcoin", assetClass: "crypto", markUsd: 96_412.5, tickSize: 0.5, isolatedOnly: false },
    { symbol: "SOL", name: "solana", assetClass: "crypto", markUsd: 212.3, tickSize: 0.01, isolatedOnly: false },
  ],
  featuredEvents: [
    { marketId: "NVDA-176", eventTitle: "nvda on dec 31", title: "nvda hits $176", yesCents: 42, noCents: 58, volumeUsd: 120_000, closesAt: Date.now() + 86_400_000 },
  ],
  policySummary: {
    allowedPrograms: [
      { name: "phoenix", programId: "PhoeNiX" },
      { name: "ember", programId: "EMBer" },
      { name: "jupiter prediction", programId: "JUPpred" },
    ],
    transferRulesCount: 0,
    systemTransferAllowed: false,
    maxLeverage: 1,
  },
};

const liveBoard: PublicBoardResponse = {
  groupId: "demo-harbor-crew",
  groupLabel: "harbor crew",
  updatedAt: Date.now(),
  cardPngUrl: "/x.png",
  leaderboard: [{ handleHash: "m", name: "maya", pnlLabel: "+$3.00", pnlDirection: "up", volumeLabel: "$20", openCount: 1, closedCount: 0, hitRatePct: null, beliefsLogged: 1 }],
  allTalk: [],
  rivalries: [
    {
      offerId: "o1", quote: "sol flips eth by friday", subject: "sol", leader: "callers", settled: false, cardPngUrl: "/r.png",
      callers: [{ name: "maya", amountLabel: "$20", pnlLabel: "+$3.00" }, { name: "jo", amountLabel: "$10", pnlLabel: "+$1.50" }],
      faders: [{ name: "dev", amountLabel: "$10", pnlLabel: "-$1.50" }],
    },
  ],
  receipts: [],
};

/** The server's markets, arena, take and board routes; returns what it was asked, as "METHOD /path". */
function liveServer(routes: { arena: Take[]; submitted: Take; board?: PublicBoardResponse }): string[] {
  const seen: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    seen.push(`${method} ${url}`);
    const body =
      url === "/api/markets/live" ? markets
        : url === "/api/takes" && method === "GET" ? { takes: routes.arena }
          : url === "/api/takes" && method === "POST" ? routes.submitted
            : url === "/api/groups/demo-harbor-crew/board" ? routes.board
              : undefined;
    return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response(JSON.stringify({ error: "not here" }), { status: 404 });
  }));
  return seen;
}

describe("payoff math", () => {
  const take = sampleTake({ text: "btc rips to 110k", author: "you", source: "web", now: 0 });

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

  it("prints signed money with an arrow and a true minus", () => {
    expect(signedUsd(10.4)).toEqual({ text: "▲ +$10.40", tone: "gain" });
    expect(signedUsd(-6)).toEqual({ text: "▼ −$6.00", tone: "loss" });
    expect(signedUsd(0)).toEqual({ text: "$0.00", tone: "flat" });
  });
});
