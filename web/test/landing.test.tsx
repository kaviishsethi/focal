import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import { breakevenLabelLeft, curveAt, legShares, pnlAt, signedUsd } from "../src/lib/payoff.ts";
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

const STAGE = "bluff keeps the receipts.";
const TRUST = "your money stays in your wallet. bluff only spends what you call.";

describe("landing page", () => {
  it("leads with the receipts, then the verdicts, the receipt, the studio and the arena", () => {
    offline();
    renderLanding();
    expect(screen.getByRole("heading", { level: 1, name: STAGE })).toBeTruthy();
    const stage = screen.getByRole("region", { name: STAGE });
    expect(
      within(stage).getByText("every take in your group chat gets stamped on solana and scored against the market. when you're sure, back it in one reply."),
    ).toBeTruthy();
    expect(within(stage).getByRole("link", { name: "try the live demo" }).getAttribute("href")).toBe("/demo");
    expect(within(stage).getByRole("link", { name: "see the receipts" }).getAttribute("href")).toBe("#lp-receipt");

    // The sections in page order, each found by its own heading.
    const sections = Array.from(screen.getByRole("main").children, (section) => [section.id, section.querySelector("h1, h2")?.textContent]);
    expect(sections).toEqual([
      ["", STAGE],
      ["lp-group", "the market settles it."],
      ["lp-receipt", "every take leaves a receipt."],
      ["lp-studio", "your turn."],
      ["", "call it or fade it."],
    ]);
  });

  it("has no safety section, even when the server sends its signing policy", async () => {
    liveServer({ arena: [], submitted: sampleTake({ text: "x", author: "anon", source: "web", now: 0 }) });
    renderLanding();
    // The markets answer carries the policy; the strip is all the page shows of it.
    expect(await screen.findByRole("region", { name: "live solana prices" })).toBeTruthy();
    expect(document.getElementById("how-it-works")).toBeNull();
    expect(document.body.textContent).not.toMatch(/never holds your money|try the guard|transfer rules|max leverage|bluff can sign for/);
    // The arena ends the page, and the footer follows it.
    const arena = screen.getByRole("region", { name: "call it or fade it." });
    expect(arena.nextElementSibling).toBeNull();
    expect(arena.parentElement!.nextElementSibling!.tagName).toBe("FOOTER");
  });

  it("keeps the header to the live demo and the dashboard, with no how it works link", () => {
    offline();
    renderLanding();
    const nav = screen.getByRole("navigation", { name: "main" });
    expect(within(nav).getAllByRole("link").map((a) => `${a.textContent || a.getAttribute("aria-label")} → ${a.getAttribute("href")}`)).toEqual([
      "bluff home → /",
      "live demo → /demo",
      "open dashboard → /dashboard",
    ]);
    expect(document.querySelector('a[href*="how-it-works"]')).toBeNull();
  });

  it("says where the money stays right under the studio's call and fade buttons, and not on a card with no basket", async () => {
    offline();
    const user = renderLanding();
    const studio = screen.getByRole("region", { name: "your turn." });
    const call = within(studio).getByRole("button", { name: "call $20" });
    const trust = within(studio).getByText(TRUST);
    // Directly under the buttons, with the status note under it. The arena's cards have no buttons, so it shows once.
    expect(call.parentElement!.nextElementSibling).toBe(trust);
    expect(trust.nextElementSibling!.textContent).toMatch(/^min \$7 · sample prices\./);
    expect(screen.getAllByText(TRUST)).toHaveLength(1);
    // A refused call replaces the status note, still under the line.
    await user.click(call);
    expect(trust.nextElementSibling).toBe(within(studio).getByRole("alert"));

    // A take with no basket has nothing to call: no buttons, so no line.
    await user.type(screen.getByLabelText("your take"), "the knicks win it all");
    await user.click(screen.getByRole("button", { name: "back it" }));
    expect(await within(studio).findByText("nothing to back this one with yet.")).toBeTruthy();
    expect(within(studio).queryByRole("button", { name: /^(call|fade) / })).toBeNull();
    expect(within(studio).queryByText(TRUST)).toBeNull();
  });

  it("opens the stage on the verdict, all talk included, and steps back to the take", async () => {
    offline();
    const user = renderLanding();
    const stage = screen.getByRole("region", { name: STAGE });
    const steps = within(stage).getByRole("radiogroup", { name: "walk through the chat" });
    expect(within(steps).getByRole("radio", { name: "3. the verdict" }).getAttribute("aria-checked")).toBe("true");
    const thread = within(stage).getByRole("log", { name: "sample group chat" });
    expect(within(thread).getByText("fed cuts rates in december, lock it")).toBeTruthy();
    expect(within(thread).getByText("call 10")).toBeTruthy();
    expect(within(thread).getByText("fade 10")).toBeTruthy();
    expect(within(thread).getByText("25 bps decrease. sam +$5.58, maya -$10")).toBeTruthy();
    expect(within(thread).getByText('dev. "the fed cuts rates in december" resolved yes. you were right, still $0 down. all talk.')).toBeTruthy();

    await user.click(within(steps).getByRole("radio", { name: "1. the take" }));
    expect(within(thread).getByText("back it then")).toBeTruthy();
    expect(within(thread).queryByText("call 10")).toBeNull();
    expect(within(thread).queryByText(/all talk\.$/)).toBeNull();

    await user.click(within(steps).getByRole("radio", { name: "2. the dare" }));
    expect(within(thread).getByText("sam's in on 25 bps decrease, maya faded it for $10. settle it.")).toBeTruthy();
    expect(within(thread).queryByText("25 bps decrease. sam +$5.58, maya -$10")).toBeNull();
  });

  it("shows the crew's scoreboard in the stage, labelled sample when the server can't be reached", () => {
    offline();
    renderLanding();
    const stage = screen.getByRole("region", { name: STAGE });
    const ticket = within(stage).getByRole("article", { name: "scoreboard" });
    expect(within(ticket).getByText("sample")).toBeTruthy();
    expect(within(ticket).queryByText("demo")).toBeNull();

    // Money down above the tear: ranked by P&L, each figure signed.
    const board = within(ticket).getByRole("list", { name: "scoreboard" });
    expect(within(board).getAllByRole("listitem").map((li) => li.querySelector(".lp-score-name")!.textContent)).toEqual(["sam", "maya", "jo"]);
    expect(within(board).getByText("▲ +$16.45")).toBeTruthy();
    expect(within(board).getByText("▼ −$10")).toBeTruthy();
    expect(within(board).getByText("▼ −$10.64")).toBeTruthy();
    expect(within(board).getByText("75% right · $77.89 in")).toBeTruthy();
    expect(within(board).getByText("none scored · $29.63 in")).toBeTruthy();

    // All talk below it.
    const talk = within(ticket).getByRole("list", { name: "all talk" });
    expect(within(talk).getByText("dev")).toBeTruthy();
    expect(within(talk).getByText("“lowkey think eth rips this month”")).toBeTruthy();
    expect(within(talk).getByText("2 takes · 100% right")).toBeTruthy();
    expect(within(talk).getByText("$0 down")).toBeTruthy();

    // No demo receipt to open without the server.
    const receipt = screen.getByRole("region", { name: "every take leaves a receipt." });
    expect(within(receipt).getByText("receipt · sample")).toBeTruthy();
    expect(within(receipt).queryByRole("link", { name: /open a demo receipt/ })).toBeNull();
    expect(within(receipt).getByText("hashed the second it's said, before the market moves. nobody can edit it after.")).toBeTruthy();
    // The verdict is the stage's to tell: the ticket keeps the take, when it was said, the market then and the hash.
    expect(Array.from(receipt.querySelectorAll("dt"), (dt) => dt.textContent)).toEqual(["the take", "said", "market then", "commitment"]);
  });

  it("keeps the hero to one primary and one secondary action, with no take input and no group label", () => {
    offline();
    renderLanding();
    const stage = screen.getByRole("region", { name: STAGE });
    expect(within(stage).queryByRole("textbox")).toBeNull();
    expect(within(stage).getAllByRole("link").map((a) => a.textContent)).toEqual(["try the live demo", "see the receipts"]);
    expect(within(stage).queryByText(/harbor crew|members/)).toBeNull();
  });

  it("prices a typed take offline as a labelled sample, with a payoff that rescales by amount", async () => {
    offline();
    const user = renderLanding();
    await user.type(screen.getByLabelText("your take"), "nvidia rips past 200");
    await user.click(screen.getByRole("button", { name: "back it" }));
    expect(await screen.findByText("“nvidia rips past 200”")).toBeTruthy();
    const studio = screen.getByRole("region", { name: "your turn." });
    expect(within(studio).getByText("long nvda")).toBeTruthy();
    expect(screen.getByText(/sample prices\. bluff's server isn't reachable/)).toBeTruthy();
    expect(within(studio).queryByRole("link", { name: "receipt" })).toBeNull();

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

  it("uses the server's take and arena when the API answers", async () => {
    // The studio opens on the curated card, so the arena shows the other one.
    const curated: Take = { ...sampleTake({ text: "btc hits 100k this month, easy", author: "@satsstacker", source: "x", now: Date.now(), id: "c1" }), demo: true };
    const live: Take = { ...sampleTake({ text: "sol is cooked", author: "anon", source: "web", now: Date.now(), id: "abc123" }) };
    const seen = liveServer({ arena: [curated, { ...live, callersCount: 3, fadersCount: 1 }], submitted: live });
    const user = renderLanding();
    expect((await screen.findByRole("link", { name: "open the card" })).getAttribute("href")).toBe("/t/abc123");
    await user.type(screen.getByLabelText("your take"), "sol is cooked");
    await user.click(screen.getByRole("button", { name: "back it" }));
    expect(await screen.findByText(/demo, no real money/)).toBeTruthy();
    expect(seen.filter((s) => s === "POST /api/takes")).toHaveLength(1);
  });

  it("shows the verdicts from the demo seed when the server can't be reached", () => {
    offline();
    renderLanding();
    const group = screen.getByRole("region", { name: "the market settles it." });

    // Bluff's verdicts: the smirk on a miss, the nod on a called shot.
    const roast = within(group).getByRole("figure", { name: "bluff calls out a bad take" });
    expect(within(roast).getByText("sam. you said tsla dumps. it's up 12%. good thing you didn't put a dollar on it.")).toBeTruthy();
    expect(within(roast).getByText(/all talk/)).toBeTruthy();
    expect(roast.querySelector("img")!.getAttribute("src")).toMatch(/smirk/);
    // The same settled win the live board leads with: sam's cpi call over jo's fade.
    const credit = within(group).getByRole("figure", { name: "bluff credits a called shot" });
    expect(within(credit).getByText("sam. fine. you called it.")).toBeTruthy();
    expect(within(credit).getByText("sam ▲ +$9.86")).toBeTruthy();
    expect(within(credit).getByText(/cpi prints hot, above 2\.8 easy/)).toBeTruthy();
    expect(within(credit).getByText(/jo ▼ −\$10/)).toBeTruthy();
    expect(credit.querySelector("img")!.getAttribute("src")).toMatch(/nod/);

    // The scoreboard lives in the stage now: each fact shows once.
    expect(within(group).queryByRole("list", { name: /scoreboard/ })).toBeNull();
    expect(within(group).queryByRole("list", { name: "all talk" })).toBeNull();

    // The heading and the two verdicts carry it: no line under the heading, no matchup, and one link on, to the board.
    expect(within(group).queryByText(/bluff says who was right/)).toBeNull();
    expect(within(group).queryByRole("region")).toBeNull();
    expect(within(group).getAllByRole("link").map((a) => a.textContent)).toEqual(["see the full group board →"]);
    expect(within(group).getByRole("link", { name: "see the full group board →" }).getAttribute("href")).toBe("/g/demo-harbor-crew");
  });

  it("reads the scoreboard, the verdicts and a demo receipt from the demo board when the server answers", async () => {
    const seen = liveServer({ arena: [], submitted: sampleTake({ text: "x", author: "anon", source: "web", now: 0 }), board: liveBoard });
    renderLanding();
    const stage = screen.getByRole("region", { name: STAGE });
    const ticket = within(stage).getByRole("article", { name: "scoreboard" });
    expect(await within(ticket).findByText("demo")).toBeTruthy();
    expect(within(ticket).queryByText("sample")).toBeNull();
    expect(seen).toContain("GET /api/groups/demo-harbor-crew/board");
    const board = within(ticket).getByRole("list", { name: "scoreboard" });
    expect(within(board).getAllByRole("listitem")).toHaveLength(1);
    expect(within(board).getByText("▲ +$3.00")).toBeTruthy();
    expect(within(board).getByText("none scored · $20 in")).toBeTruthy();
    // Nobody's all talk on this board: Bluff's own line says so.
    expect(within(ticket).queryByRole("list", { name: "all talk" })).toBeNull();
    expect(within(ticket).getByText("no all talk. everyone's put money down.")).toBeTruthy();

    const group = screen.getByRole("region", { name: "the market settles it." });
    // No settled win on this board, so no nod.
    expect(within(group).queryByRole("figure", { name: "bluff credits a called shot" })).toBeNull();

    // The board's newest receipt, where anyone can check the hash.
    const receipt = screen.getByRole("region", { name: "every take leaves a receipt." });
    expect(within(receipt).getByRole("link", { name: "open a demo receipt →" }).getAttribute("href")).toBe("/r/221f2ea9f1b9");
  });

  it("leaves the demo receipt link out when the live board has no receipts yet", async () => {
    liveServer({ arena: [], submitted: sampleTake({ text: "x", author: "anon", source: "web", now: 0 }), board: { ...liveBoard, receipts: [] } });
    renderLanding();
    expect(await within(screen.getByRole("region", { name: STAGE })).findByText("demo")).toBeTruthy();
    const receipt = screen.getByRole("region", { name: "every take leaves a receipt." });
    expect(within(receipt).queryByRole("link", { name: /open a demo receipt/ })).toBeNull();
  });

  it("credits a called shot other than the one the stage plays, whichever the server lists first", async () => {
    // Two settled $20 matchups tie on stake, so the server's order between them comes down to their random IDs.
    const settled = (quote: string, subject: string, fader: string, win: string): PublicBoardResponse["rivalries"][number] => ({
      offerId: subject, quote, subject, leader: "callers", settled: true, cardPngUrl: "",
      callers: [{ name: "sam", amountLabel: "$10", pnlLabel: win }], faders: [{ name: fader, amountLabel: "$10", pnlLabel: "-$10" }],
    });
    const rivalries = [settled("fed cuts rates in december, lock it", "25 bps decrease", "maya", "+$5.58"), settled("cpi prints hot, above 2.8 easy", "above 2.8%", "jo", "+$9.86")];
    liveServer({ arena: [], submitted: sampleTake({ text: "x", author: "anon", source: "web", now: 0 }), board: { ...liveBoard, rivalries } });
    renderLanding();
    expect(await within(screen.getByRole("region", { name: STAGE })).findByText("demo")).toBeTruthy();
    const credit = screen.getByRole("figure", { name: "bluff credits a called shot" });
    expect(within(credit).getByText(/cpi prints hot, above 2\.8 easy/)).toBeTruthy();
    expect(within(credit).queryByText(/fed cuts rates/)).toBeNull();
  });

  it("shows the live markets strip, and a ticker prices a take in the studio", async () => {
    const nvda: Take = { ...sampleTake({ text: "NVDA keeps climbing this month", author: "anon", source: "web", now: Date.now(), id: "nv1" }) };
    const seen = liveServer({ arena: [], submitted: nvda });
    const user = renderLanding();
    const strip = await screen.findByRole("region", { name: "live solana prices" });
    // Each venue is named once, on its own card with its count; the event rows say the rest.
    expect(within(strip).getByText("214 phoenix perps")).toBeTruthy();
    expect(within(strip).getByText("38 jupiter markets")).toBeTruthy();
    expect(within(strip).getAllByText(/phoenix|jupiter/)).toHaveLength(2);
    expect(within(strip).getByText("tap to price")).toBeTruthy();
    expect(within(strip).queryByText(/isolated|event legs/)).toBeNull();
    expect(within(strip).getAllByRole("button").map((b) => b.textContent)).toEqual(["NVDA$182.40", "BTC$96,413", "SOL$212.30"]);
    expect(within(strip).getByText("yes 42¢")).toBeTruthy();

    await user.click(within(strip).getByRole("button", { name: /NVDA/ }));
    expect(await screen.findByText(/live prices\. demo, no real money\./)).toBeTruthy();
    expect((screen.getByLabelText("your take") as HTMLInputElement).value).toBe("NVDA keeps climbing this month");
    expect(seen).toContain("POST /api/takes");
  });

  it("opens the studio on a take the server already priced, without writing one", async () => {
    const curated: Take = {
      ...sampleTake({ text: "btc hits 100k this month, easy", author: "@satsstacker", source: "x", now: Date.now(), id: "c1", callers: 14, faders: 6 }),
      demo: true,
      receiptId: "b2095b4d3fda",
    };
    const other: Take = {
      ...sampleTake({ text: "sol mooning to 300", author: "@solmaxi", source: "x", now: Date.now(), id: "c2", callers: 9, faders: 15 }),
      demo: true,
    };
    const seen = liveServer({ arena: [curated, other], submitted: curated });
    renderLanding();
    const studio = screen.getByRole("region", { name: "your turn." });
    expect(await within(studio).findByText("“btc hits 100k this month, easy”")).toBeTruthy();
    expect(within(studio).getByText(/live prices\. demo, no real money\./)).toBeTruthy();
    expect(within(studio).getByRole("link", { name: "receipt" }).getAttribute("href")).toBe("/r/b2095b4d3fda");
    expect(within(studio).getByText("@satsstacker")).toBeTruthy();
    expect(screen.getByLabelText("your take").getAttribute("placeholder")).toBe("say what you believe");
    expect(seen).not.toContain("POST /api/takes");

    // The arena shows the other card's seeded counts, labelled demo.
    const arena = screen.getByRole("region", { name: "call it or fade it." });
    expect(within(arena).getByRole("img", { name: "9 called, 15 faded" })).toBeTruthy();
    expect(within(arena).getByText(/· demo$/)).toBeTruthy();
  });

  it("fills the arena with three takes to call: none without a basket, not the stage's take, not the studio's opener", async () => {
    // The live list's shape: a take with no basket first, the opener (the first curated two-leg card), the stage's take.
    liveServer({
      arena: [
        { ...arenaTake("t1", "tsla misses delivery numbers this quarter"), legs: [], payoff: null },
        arenaTake("t2", "btc breaks 105k before friday"),
        { ...arenaTake("t3", "sol mooning to 300"), demo: true },
        { ...arenaTake("t4", "fed cuts rates in december, lock it"), demo: true },
        arenaTake("t5", "nvda rips past 200"),
        arenaTake("t6", "eth flips 4k"),
      ],
      submitted: arenaTake("t9", "x"),
    });
    renderLanding();
    const studio = screen.getByRole("region", { name: "your turn." });
    expect(await within(studio).findByText("“sol mooning to 300”")).toBeTruthy();
    expect(arenaQuotes()).toEqual(["“btc breaks 105k before friday”", "“nvda rips past 200”", "“eth flips 4k”"]);
  });

  it("leaves the stage's take out of the sample arena too", () => {
    offline();
    renderLanding();
    expect(arenaQuotes()).toEqual([
      "“lol jensen's cooking again, i'm not selling nvda”",
      "“btc hits 100k this month, easy”",
      "“btc dumping this week, i'm short”",
    ]);
  });

  it("leaves the arena out when no take is left to call", async () => {
    liveServer({ arena: [{ ...arenaTake("t1", "tsla misses delivery numbers this quarter"), legs: [], payoff: null }, { ...arenaTake("t2", "sol mooning to 300"), demo: true }], submitted: arenaTake("t9", "x") });
    renderLanding();
    expect(await within(screen.getByRole("region", { name: "your turn." })).findByText("“sol mooning to 300”")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "call it or fade it." })).toBeNull();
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
  receipts: [
    {
      beliefId: "d007", shortHash: "221f2ea9f1b9", memberName: "dev", quote: "lowkey think eth rips this month", status: "local", explorerUrl: null,
      beliefAt: Date.now(), url: "/r/221f2ea9f1b9",
    },
    {
      beliefId: "3e94", shortHash: "f36fa9bc2eca", memberName: "dev", quote: "fed cuts rates in december, lock it", status: "local", explorerUrl: null,
      beliefAt: Date.now() - 60_000, url: "/r/f36fa9bc2eca",
    },
  ],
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

/** A take as the server's arena lists it. */
function arenaTake(id: string, text: string): Take {
  return sampleTake({ text, author: "anon", source: "web", now: Date.now(), id });
}

/** The arena's cards by quote, in order. */
function arenaQuotes(): (string | null)[] {
  const arena = screen.getByRole("region", { name: "call it or fade it." });
  return within(arena).getAllByRole("article").map((card) => card.querySelector(".ticket-quote")!.textContent);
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
