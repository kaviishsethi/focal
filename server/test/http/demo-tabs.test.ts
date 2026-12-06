// The /demo sandbox's unified wallet & group tab: seeded opening balances, chat commands,
// unified wallet transfers for tab payments & direct sends, insufficient balance refusal,
// pool conservation, external off-wallet claims, /verify, and strict session isolation.
import { afterEach, describe, expect, it } from "vitest";
import { createDemoSessionPool } from "../../src/http/demo-sandbox.ts";
import type { DemoSessionPool } from "../../src/http/demo-sandbox.ts";
import { createPublicApi } from "../../src/http/public-api.ts";
import type { DemoMessage, DemoStateResponse } from "../../src/http/public-api.ts";
import { serve, stack } from "./harness.ts";

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function openDemo() {
  const pool: DemoSessionPool = createDemoSessionPool();
  cleanups.push(() => pool.stop());
  const server = await serve({
    publicApi: createPublicApi({ ...stack().source, demo: pool, shareSecret: "s" }),
  });
  cleanups.push(server.close);
  return { pool, server };
}

function balanceCents(state: DemoStateResponse, id: string): number {
  const raw = state.members.find((m) => m.id === id)!.balanceUsd.replace(/,/g, "");
  return Math.round(Number(raw) * 100);
}

function poolCents(state: DemoStateResponse): number {
  return state.members.reduce((sum, m) => sum + Math.round(Number(m.balanceUsd.replace(/,/g, "")) * 100), 0);
}

describe("/demo unified wallet, tabs, and direct sends", () => {
  it("seeds the opening tab with dinner split + 9-day gas IOU without leaking phone handles", async () => {
    const { server } = await openDemo();
    const visitor = server.visitor();
    const res = await visitor("GET", "/api/demo/state");
    expect(res.status).toBe(200);
    const state = res.body as DemoStateResponse;

    expect(state.tab.balances).toEqual(expect.arrayContaining([
      { from: "dev", fromHandle: "dev", to: "sam", toHandle: "sam", amountUsd: 61, amountLabel: "$61", days: 9, pendingUsd: 0 },
      { from: "maya", fromHandle: "maya", to: "sam", toHandle: "sam", amountUsd: 21, amountLabel: "$21", days: 0, pendingUsd: 0 },
      { from: "jo", fromHandle: "jo", to: "sam", toHandle: "sam", amountUsd: 21, amountLabel: "$21", days: 0, pendingUsd: 0 },
    ]));
    expect(state.tab.pendingSettlements).toEqual([]);
    expect(state.tab.recentExpenses).toEqual(expect.arrayContaining([
      expect.objectContaining({ payer: "sam", label: "dinner", totalLabel: "$84", status: "open" }),
      expect.objectContaining({ payer: "sam", label: "gas", totalLabel: "$40", status: "open" }),
    ]));
    // Bluff posted the opening dinner split readback in the chat transcript.
    expect(state.messages.some((m) => m.senderId === "bluff" && m.text.includes("$84 for dinner. sam paid."))).toBe(true);
    // Synthetic phone numbers never leak into DemoStateResponse.
    expect(res.text).not.toContain("+1555");
  });

  it("moves unified demo wallet balances on tab pay & partial pay while conserving total pool", async () => {
    const { server } = await openDemo();
    const visitor = server.visitor();
    await visitor("GET", "/api/demo/state");

    // Nudge dev on the 9-day tab.
    const nudged = await visitor("POST", "/api/demo/message", { memberId: "sam", text: "nudge dev" });
    expect(nudged.status).toBe(200);
    expect(nudged.body.messages.some((m: DemoMessage) =>
      m.senderId === "bluff" && m.text.includes("that's not a tab anymore, that's a position."))).toBe(true);

    // Even after moving a perp market (which advances the tracker clock by > 1 day), a new payment must not expire.
    const moved = await visitor("POST", "/api/demo/market", { kind: "perp", symbol: "NVDA", deltaPct: 2 });
    expect(moved.status).toBe(200);
    const beforePay = moved.body as DemoStateResponse;
    const mayaBefore = balanceCents(beforePay, "maya");
    const samBefore = balanceCents(beforePay, "sam");
    const devBefore = balanceCents(beforePay, "dev");
    const poolBefore = poolCents(beforePay);

    // Maya initiates a unified wallet payment for her $21 share.
    const payMsg = await visitor("POST", "/api/demo/message", { memberId: "maya", text: "pay sam 21" });
    expect(payMsg.status).toBe(200);
    const afterRequest = payMsg.body as DemoStateResponse;
    // Unsettled request has not moved balances yet.
    expect(balanceCents(afterRequest, "maya")).toBe(mayaBefore);
    expect(balanceCents(afterRequest, "sam")).toBe(samBefore);

    const readback = afterRequest.messages.find((m) => m.payAction !== undefined);
    expect(readback).toBeDefined();
    expect(readback!.payAction).toEqual({
      settlementId: expect.any(String),
      amountLabel: "$21",
      payer: "maya",
      payerHandle: "maya",
      payee: "sam",
      purpose: "tab",
      settled: false,
    });
    const settlementId = readback!.payAction!.settlementId;
    expect(afterRequest.tab.pendingSettlements).toEqual([
      {
        id: settlementId,
        from: "maya",
        fromHandle: "maya",
        to: "sam",
        toHandle: "sam",
        amountUsd: 21,
        amountLabel: "$21",
        rail: "demo",
        purpose: "tab",
        status: "requested",
        note: null,
      },
    ]);

    // Verify before settling: pending_confirmation.
    const beforeVerify = await visitor("GET", `/api/demo/settlements/${settlementId}/verify`);
    expect(beforeVerify.status).toBe(200);
    expect(beforeVerify.body).toEqual({
      ok: true,
      settlement: {
        id: settlementId,
        from: "maya",
        to: "sam",
        amountLabel: "$21",
        rail: "demo",
        status: "requested",
        note: null,
        createdAt: expect.any(Number),
        settledAt: null,
      },
      provenance: "pending_confirmation",
      chainProof: "not_applicable",
    });

    // Click confirm via POST /api/demo/pay -> moves -$21 maya / +$21 sam in the same wallets.
    const paid = await visitor("POST", "/api/demo/pay", { settlementId });
    expect(paid.status).toBe(200);
    const afterPay = paid.body as DemoStateResponse;
    expect(afterPay.messages.find((m) => m.id === readback!.id)?.payAction?.settled).toBe(true);
    expect(afterPay.messages.some((m) => m.senderId === "bluff" && m.text === "maya's square with sam.")).toBe(true);
    expect(afterPay.tab.balances.some((b) => b.fromHandle === "maya")).toBe(false);
    expect(afterPay.tab.pendingSettlements).toEqual([]);
    expect(balanceCents(afterPay, "maya")).toBe(mayaBefore - 2100);
    expect(balanceCents(afterPay, "sam")).toBe(samBefore + 2100);
    expect(balanceCents(afterPay, "dev")).toBe(devBefore);
    expect(poolCents(afterPay)).toBe(poolBefore);

    // Verify after settling: demo_simulated.
    const afterVerify = await visitor("GET", `/api/demo/settlements/${settlementId}/verify`);
    expect(afterVerify.status).toBe(200);
    expect(afterVerify.body).toEqual({
      ok: true,
      settlement: {
        id: settlementId,
        from: "maya",
        to: "sam",
        amountLabel: "$21",
        rail: "demo",
        status: "settled",
        note: null,
        createdAt: expect.any(Number),
        settledAt: expect.any(Number),
      },
      provenance: "demo_simulated",
      chainProof: "not_applicable",
    });

    // Double-pay returns 409; unknown returns 404; bad body returns 400.
    expect((await visitor("POST", "/api/demo/pay", { settlementId })).status).toBe(409);
    expect((await visitor("POST", "/api/demo/pay", { settlementId: "does-not-exist" })).status).toBe(404);
    expect((await visitor("POST", "/api/demo/pay", {})).status).toBe(400);

    // Partial settlement: dev pays sam $20 out of $61 -> -$20 dev, +$20 sam, "$41" remaining.
    const devPay = await visitor("POST", "/api/demo/message", { memberId: "dev", text: "pay sam 20" });
    const devReadback = (devPay.body as DemoStateResponse).messages.find((m) => m.payAction && !m.payAction.settled)!;
    const devSettled = await visitor("POST", "/api/demo/pay", { settlementId: devReadback.payAction!.settlementId });
    expect(devSettled.status).toBe(200);
    const afterDevPay = devSettled.body as DemoStateResponse;
    expect(afterDevPay.messages.some((m) => m.senderId === "bluff" && m.text === "dev's down to $41 with sam.")).toBe(true);
    expect(afterDevPay.tab.balances.find((b) => b.fromHandle === "dev")).toMatchObject({
      amountUsd: 41,
      amountLabel: "$41",
    });
    expect(balanceCents(afterDevPay, "dev")).toBe(devBefore - 2000);
    expect(balanceCents(afterDevPay, "sam")).toBe(samBefore + 2100 + 2000);
    expect(poolCents(afterDevPay)).toBe(poolBefore);
  });

  it("supports direct P2P send in chat, moves unified wallet balances, and refuses insufficient balance", async () => {
    const { server } = await openDemo();
    const visitor = server.visitor();
    const initial = (await visitor("GET", "/api/demo/state")).body as DemoStateResponse;
    const samBefore = balanceCents(initial, "sam");
    const joBefore = balanceCents(initial, "jo");
    const mayaBefore = balanceCents(initial, "maya");
    const poolBefore = poolCents(initial);
    const tabsBefore = initial.tab.balances;

    // Direct send: sam sends jo $15 for coffee (does not touch tab balances).
    const askSend = await visitor("POST", "/api/demo/message", { memberId: "sam", text: "send jo $15 for coffee" });
    expect(askSend.status).toBe(200);
    const sendCard = (askSend.body as DemoStateResponse).messages.find((m) => m.payAction?.purpose === "send");
    expect(sendCard?.payAction).toEqual({
      settlementId: expect.any(String),
      amountLabel: "$15",
      payer: "sam",
      payerHandle: "sam",
      payee: "jo",
      purpose: "send",
      settled: false,
    });

    const sent = await visitor("POST", "/api/demo/pay", { settlementId: sendCard!.payAction!.settlementId });
    expect(sent.status).toBe(200);
    const afterSend = sent.body as DemoStateResponse;
    expect(afterSend.messages.find((m) => m.id === sendCard!.id)?.payAction?.settled).toBe(true);
    expect(afterSend.messages.some((m) => m.senderId === "bluff" && m.text === "sent. $15, sam to jo. for coffee.")).toBe(true);
    expect(balanceCents(afterSend, "sam")).toBe(samBefore - 1500);
    expect(balanceCents(afterSend, "jo")).toBe(joBefore + 1500);
    expect(poolCents(afterSend)).toBe(poolBefore);
    // Direct sends never alter group tab balances.
    expect(afterSend.tab.balances).toEqual(tabsBefore);

    // Insufficient balance refusal via POST /api/demo/pay: maya has ~$240 and tries to send $300.
    const bigSend = await visitor("POST", "/api/demo/message", { memberId: "maya", text: "send jo $300" });
    expect(bigSend.status).toBe(200);
    const bigCard = (bigSend.body as DemoStateResponse).messages.find((m) => m.payAction?.payerHandle === "maya" && !m.payAction.settled);
    expect(bigCard).toBeDefined();

    const refused = await visitor("POST", "/api/demo/pay", { settlementId: bigCard!.payAction!.settlementId });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("not enough in your bluff wallet");

    // Also refused when confirming via 👍 reaction in chat.
    const reacted = await visitor("POST", "/api/demo/react", { memberId: "maya", messageId: bigCard!.id, emoji: "👍" });
    expect(reacted.status).toBe(200);
    const afterRefusal = reacted.body as DemoStateResponse;
    expect(afterRefusal.messages.some((m) => m.senderId === "bluff" && m.text === "not enough usdc in your bluff wallet.")).toBe(true);
    expect(afterRefusal.messages.find((m) => m.id === bigCard!.id)?.payAction?.settled).toBe(false);
    expect(balanceCents(afterRefusal, "maya")).toBe(mayaBefore);
    expect(balanceCents(afterRefusal, "jo")).toBe(joBefore + 1500);
    expect(poolCents(afterRefusal)).toBe(poolBefore);
  });

  it("keeps external off-wallet settlements ('jo paid me') separate from Bluff wallet balances", async () => {
    const { server } = await openDemo();
    const visitor = server.visitor();
    const initial = (await visitor("GET", "/api/demo/state")).body as DemoStateResponse;
    const joBefore = balanceCents(initial, "jo");
    const samBefore = balanceCents(initial, "sam");
    const mayaBefore = balanceCents(initial, "maya");

    // Clicking `pay` on maya's balance (as debtor, `pay sam` with no amount), then confirming via 👍 reaction.
    const askPay = await visitor("POST", "/api/demo/message", { memberId: "maya", text: "pay sam" });
    expect(askPay.status).toBe(200);
    const payCard = (askPay.body as DemoStateResponse).messages.find((m) => m.payAction?.payerHandle === "maya")!;
    const thumbs = await visitor("POST", "/api/demo/react", { memberId: "maya", messageId: payCard.id, emoji: "👍" });
    expect(thumbs.status).toBe(200);
    const afterThumbs = thumbs.body as DemoStateResponse;
    expect(afterThumbs.messages.find((m) => m.id === payCard.id)?.payAction?.settled).toBe(true);
    expect(balanceCents(afterThumbs, "maya")).toBe(mayaBefore - 2100);
    expect(balanceCents(afterThumbs, "sam")).toBe(samBefore + 2100);

    // Off-wallet settlement ("jo paid me"): clears jo's tab without moving Bluff wallet balances.
    const paidMe = await visitor("POST", "/api/demo/message", { memberId: "sam", text: "jo paid me" });
    expect(paidMe.status).toBe(200);
    const paidMeState = paidMe.body as DemoStateResponse;
    expect(paidMeState.messages.some((m) => m.senderId === "bluff" && m.text === "jo's square with sam.")).toBe(true);
    expect(paidMeState.tab.balances.some((b) => b.fromHandle === "jo")).toBe(false);
    expect(balanceCents(paidMeState, "jo")).toBe(joBefore);
    expect(balanceCents(paidMeState, "sam")).toBe(samBefore + 2100);
  });

  it("strictly scopes /api/demo/pay and /api/demo/settlements/:id/verify to the caller's session", async () => {
    const { server } = await openDemo();
    const alice = server.visitor();
    const bob = server.visitor();
    const stranger = server.visitor();

    await alice("GET", "/api/demo/state");
    await bob("GET", "/api/demo/state");
    const payMsg = await alice("POST", "/api/demo/message", { memberId: "maya", text: "pay sam 21" });
    const settlementId = (payMsg.body as DemoStateResponse).messages.find((m) => m.payAction)?.payAction?.settlementId!;
    expect(settlementId).toBeTruthy();

    // Neither bob nor an uncookied stranger can inspect or settle alice's payment.
    expect((await bob("GET", `/api/demo/settlements/${settlementId}/verify`)).status).toBe(404);
    expect((await stranger("GET", `/api/demo/settlements/${settlementId}/verify`)).status).toBe(404);
    expect((await bob("POST", "/api/demo/pay", { settlementId })).status).toBe(404);

    // Alice's settlement is still requested and intact.
    expect((await alice("GET", `/api/demo/settlements/${settlementId}/verify`)).body.settlement.status).toBe("requested");
  });
});
