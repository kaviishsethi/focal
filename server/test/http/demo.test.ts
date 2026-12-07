// The /demo sandbox: its venues pair a Phoenix perp with a Jupiter market the way the live catalog does, its reader
// hears a hedge, its opening scenario is real, every number agrees across the chat, the board and the dashboard, and
// no visitor ever sees another's chat.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { confidenceOf, createDemoSandbox, createDemoSessionPool, DemoCatalog, demoReader } from "../../src/http/demo-sandbox.ts";
import type { DemoSandbox, DemoSessionPool } from "../../src/http/demo-sandbox.ts";
import { createPublicApi } from "../../src/http/public-api.ts";
import { TakeIntakeService } from "../../src/sources/intake.ts";
import { serve, stack } from "./harness.ts";

async function basketOf(text: string) {
  const intake = new TakeIntakeService({
    catalog: new DemoCatalog(Date.now()), readBeliefs: (window) => demoReader.readBeliefs(window), readMarkets: demoReader.readMarkets,
    history: () => [],
  });
  const { offer, beliefs } = await intake.evaluate(text, { source: "web", authorHandle: "web:a", authorName: "a", at: Date.now() });
  return { beliefs, legs: offer?.basket.legs.map((leg) => (leg.kind === "event" ? `${leg.outcome} ${leg.marketId}` : `${leg.side} ${leg.symbol}`)) };
}

describe("the demo's venues and reader", () => {
  it("pairs each perp take with its Jupiter level, mirrors a bear onto NO, and keeps event takes event-only", async () => {
    expect((await basketOf("lol jensen's cooking again, i'm not selling")).legs).toEqual(["long NVDA", "yes jup-nvda-150"]);
    expect((await basketOf("btc hits 100k this month, easy")).legs).toEqual(["long BTC", "yes jup-btc-100k"]);
    expect((await basketOf("sol mooning to 300")).legs).toEqual(["long SOL", "yes jup-sol-300"]);
    expect((await basketOf("btc dumping hard, i'm short")).legs).toEqual(["short BTC", "no jup-btc-100k"]);
    expect((await basketOf("fed cuts rates in december, lock it")).legs).toEqual(["yes jup-fed-dec"]);
    expect((await basketOf("openai ipo before 2027? no way")).legs).toEqual(["no jup-openai-ipo"]);
    expect((await basketOf("cpi prints hot, above 2.8 easy")).legs).toEqual(["yes jup-cpi-nov"]);
    expect((await basketOf("gold rips this month")).legs).toEqual(["long XAU"]);
  });

  it("reads a hedge as low confidence even next to a strong word", async () => {
    expect(confidenceOf("lowkey think eth rips this month")).toBe("low");
    expect(confidenceOf("Low key nvda pumps")).toBe("low");
    expect(confidenceOf("idk, btc mooning")).toBe("low");
    expect(confidenceOf("eth rips")).toBe("high");
    expect(confidenceOf("eth goes up")).toBe("medium");
    const { beliefs } = await basketOf("lowkey think eth rips this month");
    expect(beliefs).toMatchObject([{ kind: "price", confidence: "low", tell: "lowkey" }]);
  });
});

describe("the demo's opening scenario", () => {
  let sandbox: DemoSandbox;
  beforeAll(async () => {
    sandbox = await createDemoSandbox();
  });
  afterAll(() => sandbox.stop());

  it("opens with live calls and a fade, settled wins, a scored miss, an open card, rivalries and receipts", () => {
    const { positions, openCards, settled, rivalries, metrics, mode } = sandbox.dashboard();
    expect(mode).toBe("demo");
    expect(positions.map(({ side, legs }) => [side, legs.map(({ label }) => label.split(" on ")[0])])).toEqual([
      ["call", ["long xau"]],
      ["fade", ["short btc", "no"]],
      ["call", ["long nvda", "yes"]],
    ]);
    const ethCard = openCards.find(({ quote }) => quote === "lowkey think eth rips this month");
    expect(ethCard).toMatchObject({ authorName: "dev", callersCount: 0, fadersCount: 0 });
    expect(ethCard?.legs.map(({ kind }) => kind)).toEqual(["perp", "event"]);
    // The tracker roasted the tesla short in the chat, as a reply to the take; that roast is its verdict here.
    const roastLine = "sam. you said tsla dumps. it's up 12%. good thing you didn't put a dollar on it.";
    expect(settled).toMatchObject([
      { kind: "take", side: null, outcome: "wrong", quote: "tesla tanking this week", pnlUsd: null, verdictLine: roastLine },
      { kind: "position", side: "call", outcome: "right", quote: "cpi prints hot, above 2.8 easy" },
      { kind: "position", side: "call", outcome: "right", quote: "fed cuts rates in december, lock it" },
    ]);
    // sam's four takes: nvda up, gold up and cpi resolved yes are right; the tesla short is wrong.
    expect([metrics.hitRatePct, metrics.beliefsLogged, metrics.openCount, metrics.closedCount]).toEqual([75, 4, 3, 2]);
    expect(metrics.realizedPnlUsd).toBeGreaterThan(0);
    expect(rivalries.map(({ settled: done, leader }) => [done, leader])).toEqual([[false, "faders"], [true, "callers"], [true, "callers"]]);
    expect([...positions, ...settled].every((item) => item.receiptId !== null)).toBe(true);
    expect(sandbox.board().receipts.length).toBeGreaterThanOrEqual(7);
    const { messages } = sandbox.state();
    const take = messages.find(({ text }) => text === "tesla tanking this week")!;
    expect(messages.find(({ replyTo, senderId }) => senderId === "bluff" && replyTo === take.id)?.text).toBe(roastLine);
  });

  it("agrees with the board and the chat's balances to the cent", () => {
    const { metrics, member } = sandbox.dashboard();
    const row = sandbox.board().leaderboard.find((candidate) => candidate.name === "sam")!;
    const signed = `${metrics.netPnlUsd > 0 ? "+" : metrics.netPnlUsd < 0 ? "-" : ""}$${Math.abs(metrics.netPnlUsd).toFixed(2).replace(/\.00$/, "")}`;
    expect(row.pnlLabel).toBe(signed);
    expect([row.openCount, row.closedCount, row.hitRatePct, row.beliefsLogged])
      .toEqual([metrics.openCount, metrics.closedCount, metrics.hitRatePct, metrics.beliefsLogged]);
    expect(sandbox.state().members.find((candidate) => candidate.id === "sam")!.balanceUsd).toBe(member.balanceUsd!.toFixed(2));
    // Cash plus what's held is the $250 start plus the P&L: what a call leaves unspent stays in the wallet.
    expect(metrics.totalEquityUsd).toBeCloseTo(250 + metrics.netPnlUsd, 2);
  });
});

describe("demo sessions", () => {
  let pool: DemoSessionPool;
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    await pool.stop();
  });

  it("keeps each visitor's chat to themselves, and a read with no session gets the showcase, never someone's chat", async () => {
    pool = createDemoSessionPool();
    const server = await serve({ publicApi: createPublicApi({ ...stack().source, demo: pool, shareSecret: "s" }) });
    close = server.close;
    const alice = server.visitor();
    const bob = server.visitor();
    const stranger = server.visitor();
    expect((await alice("POST", "/api/demo/message", { memberId: "maya", text: "tesla tanking, alice was here" })).status).toBe(200);
    const aliceState = (await alice("GET", "/api/demo/state")).body;
    const bobState = (await bob("GET", "/api/demo/state")).body;
    const said = (state: { messages: { text: string }[] }) => state.messages.some(({ text }) => text.includes("alice was here"));
    expect(said(aliceState)).toBe(true);
    expect(said(bobState)).toBe(false);
    const board = (await stranger("GET", "/api/groups/demo-harbor-crew/board")).body;
    expect(board.receipts.some(({ quote }: { quote: string }) => quote.includes("alice was here"))).toBe(false);
    // A stranger's read made no session of its own.
    const aliceReceipt = aliceState.board.receipts.find(({ quote }: { quote: string }) => quote.includes("alice was here"));
    expect(aliceReceipt).toBeDefined();
    expect((await stranger("GET", `/api/receipts/${aliceReceipt.shortHash}`)).status).toBe(404);
    expect((await alice("GET", `/api/receipts/${aliceReceipt.shortHash}`)).status).toBe(200);
  });
});
