import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Belief, EventBelief, EventMarket, MarketRelation } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { createChatLoop, settlementCode } from "../../src/bot/loop.ts";
import type { TabLoopDeps } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { parseTabCommand } from "../../src/bot/tab-commands.ts";
import { createTelegram } from "../../src/bot/telegram.ts";
import type { ChatTransport, InboundEvent, InboundMessage, InboundReaction } from "../../src/bot/transport.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";
import { createIMessageTransport } from "../../src/imessage/transport.ts";
import { createPaymentService, createTabStore } from "../../src/ledger/index.ts";
import type { ExecutePaymentResult, PaymentRpc, PaymentService } from "../../src/ledger/index.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const start = Date.parse("2026-12-01T15:00:00Z");
const day = 24 * 3_600_000;
const groupId = "-100200";
const sam = "100001";
const maya = "100002";
const dev = "100003";
const jo = "100004";
const quote = "lol jensen's cooking again, i'm not selling";
const names: Record<string, string> = { [sam]: "sam", [maya]: "maya", [dev]: "dev", [jo]: "jo" };

function harness(options: {
  payments?: "demo" | "live"; livePay?: boolean; tabs?: Partial<TabLoopDeps>; setupUrl?: string;
  /** Live: a payment service that tells paused from missing, by handle. */
  walletStatus?: Record<string, "active" | "paused" | "missing">;
} = {}) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const identities = new ChatIdentities(db);
  const members = new ChatMembers(db, wallets, identities);
  const store = createTabStore(db);
  // Live: the real service for its wallet checks and requests, with the send itself (Track 1's signer) stubbed.
  const execute = vi.fn<PaymentService["executePayment"]>();
  const payments: PaymentService = options.payments === "live"
    ? {
      ...createPaymentService({
        store, mode: "live", livePaymentsEnabled: true, publicUrl: "https://bluff.example", rpc: {} as PaymentRpc,
        lookupWallet: (_scope, handle) => (handle === sam ? { privyUserId: "p-sam", address: "SamAddr" }
          : handle === maya ? { privyUserId: "p-maya", address: "MayaAddr" } : null),
      }),
      canCreateLivePay: options.livePay ?? true,
      executePayment: execute,
      ...options.walletStatus && { walletStatusFor: async (_scope, handle) => options.walletStatus![handle] ?? "missing" },
    }
    : createPaymentService({ store, mode: "demo", livePaymentsEnabled: false });
  const readBeliefs = vi.fn<(window: ChatWindow, now: number) => Promise<Belief[]>>().mockImplementation(async (window) =>
    window.messages.filter((message) => message.text === quote).map((source) => ({
      kind: "price", id: `belief-${source.messageId}`, groupId: window.groupId, memberId: source.memberId,
      messageIds: [source.messageId], quote: source.text, subject: "NVIDIA", ticker: null, assetClass: "equity",
      direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: source.at,
    }) satisfies Belief));
  const readMarkets = vi.fn<(belief: EventBelief, candidates: readonly EventMarket[], now: number) =>
    Promise<MarketRelation[]>>().mockResolvedValue([]);
  const sent: { text: string; replyTo?: string; id: string }[] = [];
  /** One sequence for every message in the chat, as Telegram numbers them. */
  let nextId = 1;
  const transport: ChatTransport = {
    app: "telegram",
    cardFormat: "text",
    limits: { messages: 60, windowMs: 60_000, typingRefreshMs: 60_000 },
    send: async (_group, text, { replyTo }) => {
      const id = String(nextId++);
      sent.push({ text, replyTo, id });
      return id;
    },
    react: async () => {},
    typing: async () => {},
    ...options.setupUrl && { startLink: (token: string) => `https://t.me/BluffBot?start=${token}` },
  };
  const onPayMessage = vi.fn<NonNullable<TabLoopDeps["onPayMessage"]>>();
  const loop = createChatLoop({
    transport, storage, members, identities, wallets, executor: new PaperExecutor(db), catalog: recordedCatalog(),
    readBeliefs, readMarkets, logger: { warn: vi.fn(), info: vi.fn() }, random: () => 0, instant: true, setupUrl: options.setupUrl,
    tabs: { store, payments, app: "telegram", onPayMessage, ...options.tabs },
  });
  let event = 0;
  const message = async (handle: string, text: string, extra: Partial<InboundMessage> = {}) => {
    const id = String(nextId++);
    event++;
    const inbound: InboundMessage = {
      kind: "message", eventId: `telegram:${groupId}:${id}`, groupId, messageId: id, handle,
      fallbackName: names[handle] ?? "kev", text, media: [], original: true, at: Date.now(), directed: false,
      directedText: text, ...extra,
    };
    await loop.receive(inbound);
    await loop.flush();
    return inbound;
  };
  const react = async (handle: string, messageId: string) => {
    const inbound: InboundReaction = {
      kind: "reaction", eventId: `telegram:${groupId}:reaction:${++event}`, groupId, messageId, handle,
      fallbackName: names[handle] ?? "kev", emoji: "👍", added: true, at: Date.now(),
    };
    await loop.receive(inbound);
    await loop.flush();
  };
  /** Everyone says hi, so the roster knows them. */
  const join = async (...handles: string[]) => {
    for (const handle of handles) await message(handle, "hey");
  };
  /** What Bluff said since the last call. */
  let seen = 0;
  const said = () => {
    const out = sent.slice(seen).map((item) => item.text);
    seen = sent.length;
    return out;
  };
  const last = () => sent.at(-1)!;
  const balances = () => store.getSnapshot({ app: "telegram", groupId }).balances
    .map((b) => `${names[b.fromHandle]}>${names[b.toHandle]} ${b.amountCents}`).sort();
  const settlements = () => store.getSnapshot({ app: "telegram", groupId }).settlements;
  return {
    db, wallets, identities, store, loop, message, react, join, said, last, sent, balances, settlements, readBeliefs, onPayMessage,
    execute,
  };
}

let h: ReturnType<typeof harness> | undefined;

beforeEach(() => {
  // Only the clock: the loop's instant reads still run on real zero-length timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
});

afterEach(async () => {
  await h?.loop.stop();
  h?.db.close();
  h = undefined;
  vi.useRealTimers();
});

describe("the group's tab", () => {
  it("logs a split, reads the tabs back, and keeps bill lines away from the reader and the board", async () => {
    h = harness();
    await h.join(sam, maya, dev, jo);
    h.said();
    await h.message(sam, "split 84 for dinner with maya dev jo");
    expect(h.said()).toEqual(["i keep the tab. you pay each other.", "$84 for dinner. sam paid. maya, dev, jo $21 each."]);
    await h.message(sam, "split $10 with maya dev");
    expect(h.said()).toEqual(["$10. sam paid. maya, dev $3.33 each. the extra cent's on sam."]);
    await h.message(maya, "tabs");
    expect(h.said()).toEqual(["tabs\nmaya owes sam $24.33\ndev owes sam $24.33\njo owes sam $21"]);
    await h.message(jo, "my tab");
    expect(h.said()).toEqual(["jo. you owe sam $21."]);
    await h.message(sam, "board");
    expect(h.said().join("\n")).not.toMatch(/\$24|\$21|dinner/);
    const read = h.readBeliefs.mock.calls.flatMap(([window]) => window.messages.map((message) => message.text));
    expect(read.filter((text) => /split|tabs|my tab/.test(text))).toEqual([]);
  });

  it("splits custom amounts, weights and percentages, and says what's wrong with a bad one", async () => {
    h = harness();
    await h.join(sam, maya, dev);
    h.said();
    await h.message(sam, "split 84 for dinner: maya 30, dev 25");
    expect(h.said()).toEqual(["i keep the tab. you pay each other.", "$84 for dinner. sam paid. maya $30, dev $25."]);
    await h.message(sam, "split 120 with maya x2, dev, me");
    expect(h.said()).toEqual(["$120. sam paid. maya $60, dev $30."]);
    await h.message(sam, "split 120: maya 50%, dev 25%, me 25%");
    expect(h.said()).toEqual(["$120. sam paid. maya $60, dev $30.", "sam's paid the last three. sam, you're the group's bank now."]);
    await h.message(sam, "split 84: maya 60, dev 30");
    expect(h.said()).toEqual(["that's $90 on an $84 bill."]);
    await h.message(sam, "split 120: maya 50%, dev 40%");
    expect(h.said()).toEqual(["those add up to 90%. make it 100."]);
    await h.message(sam, "split 84 with me");
    expect(h.said()).toEqual(["that's just you. keep it."]);
    await h.message(sam, "split 20000 with maya");
    expect(h.said()).toEqual(["say it again with the amount."]);
    await h.message(sam, "dev owes me 40 for gas");
    expect(h.said()).toEqual(["dev owes sam $40. for gas."]);
  });

  it("names the bank on a third bill running", async () => {
    h = harness();
    await h.join(sam, maya);
    for (const amount of [10, 20, 30]) await h.message(sam, `split ${amount} with maya`);
    expect(h.said().slice(-2)).toEqual(["$30. sam paid. maya $15.", "sam's paid the last three. sam, you're the group's bank now."]);
  });

  it("reads back an N-ways split from who's been talking, and logs it on the payer's 👍", async () => {
    h = harness();
    await h.join(sam, maya, dev, jo);
    h.said();
    await h.message(sam, "split 84 3 ways");
    expect(h.said()).toEqual(["who's in? say split 84 with and the names."]);
    await h.message(sam, "split 84 4 ways");
    expect(h.said()).toEqual(["$84, 4 ways: sam, maya, dev, jo. $21 each. sam, 👍 if that's right."]);
    const readback = h.last().id;
    expect(h.balances()).toEqual([]);
    await h.react(maya, readback);
    expect(h.said()).toEqual([]);
    await h.react(sam, readback);
    expect(h.said()).toEqual(["$84. sam paid. maya, dev, jo $21 each."]);
    expect(h.balances()).toEqual(["dev>sam 2100", "jo>sam 2100", "maya>sam 2100"]);
  });

  it("nudges by age, roasts a call made since the tab opened, and only once a day", async () => {
    h = harness({ tabs: { recentTradeOf: (_group, member, since) =>
      member === dev && since === start ? { asset: "nvda", amountUsd: 20, dayLabel: "tuesday" } : null } });
    await h.join(sam, maya, dev);
    await h.message(sam, "split 122 with dev");
    h.said();
    await h.message(maya, "nudge dev");
    expect(h.said()).toEqual(["dev. $61 to sam. no rush. there's a little rush."]);
    await h.message(maya, "nudge dev");
    expect(h.said()).toEqual(["already nudged dev today."]);
    vi.setSystemTime(start + 5 * day);
    await h.message(sam, "nudge dev");
    expect(h.said()).toEqual(["dev. you found $20 for nvda tuesday. sam's still waiting on $61."]);
    vi.setSystemTime(start + 9 * day);
    await h.message(sam, "nudge dev");
    expect(h.said()).toEqual(["dev. $61 to sam, 9 days. that's not a tab anymore, that's a position."]);
    await h.message(sam, "nudge maya");
    expect(h.said()).toEqual(["maya's square. nudge someone who owes."]);
    await h.message(maya, "tabs");
    expect(h.said()).toEqual(["tabs\ndev owes sam $61, 9 days"]);
  });

  it("finds the debtor's own call for the roast when no recentTradeOf is given", async () => {
    h = harness();
    await h.join(sam, dev);
    await h.message(sam, "split 122 with dev");
    // Dev's Telegram account, linked to the wallet of their phone number.
    const phone = "+14155550003";
    h.wallets.saveMember({ handle: phone, privyUserId: "pdev", walletId: "wdev", address: "addr" }, start);
    h.wallets.setSigner(phone, "active", start);
    h.identities.link(h.identities.issue("telegram", dev, start, "web"), phone, start);
    vi.setSystemTime(start + day);
    await h.message(dev, quote);
    await h.loop.flush();
    await h.message(dev, "call 20");
    vi.setSystemTime(start + 4 * day);
    h.said();
    await h.message(sam, "nudge dev");
    const weekday = new Date(start + day).toLocaleDateString("en-US", { weekday: "long" }).toLowerCase();
    expect(h.said()).toEqual([`dev. you found $20 for nvda ${weekday}. sam's still waiting on $61.`]);
  });

  it("settles a debtor's claim only on the creditor's 👍, and the creditor's word at once", async () => {
    h = harness();
    await h.join(sam, maya, dev);
    await h.message(sam, "split 63 with maya dev");
    h.said();
    await h.message(maya, "paid sam 21 on venmo");
    expect(h.said()).toEqual(["maya says $21 to sam, on venmo. sam, 👍 if it landed."]);
    const claim = h.last().id;
    expect(h.balances()).toEqual(["dev>sam 2100", "maya>sam 2100"]);
    await h.react(maya, claim);
    await h.react(dev, claim);
    expect(h.said()).toEqual([]);
    expect(h.balances()).toEqual(["dev>sam 2100", "maya>sam 2100"]);
    await h.react(sam, claim);
    expect(h.said()).toEqual(["maya's square with sam."]);
    expect(h.balances()).toEqual(["dev>sam 2100"]);

    await h.message(sam, "dev paid me 10");
    expect(h.said()).toEqual(["dev's down to $11 with sam."]);
    await h.message(sam, "dev paid me 20");
    expect(h.said()).toEqual(["that's more than dev owes. it's $11."]);
    await h.message(dev, "paid sam 11");
    const second = h.last().id;
    h.said();
    await h.message(sam, "got it", { replyTo: second });
    expect(h.said()).toEqual(["dev's square with sam."]);
    expect(h.balances()).toEqual([]);
  });

  it("pays on paper in the demo, by code or 👍, and tells the web", async () => {
    h = harness();
    await h.join(sam, maya, dev);
    await h.message(sam, "split 42 with maya dev");
    h.said();
    await h.message(maya, "pay sam");
    const [readback] = h.said();
    const settlementId = h.store.getSnapshot({ app: "telegram", groupId }).settlements[0]!.id;
    expect(readback).toBe(`paper mode. no real money moves.\nmaya, $14 to sam. 👍 or say confirm ${settlementCode(settlementId)} to send.`);
    expect(h.onPayMessage).toHaveBeenCalledWith(expect.objectContaining({ settlementId, payUrl: null, amountCents: 1_400n, purpose: "tab" }));
    await h.message(sam, `confirm ${settlementCode(settlementId)}`);
    expect(h.said()).toEqual([]);
    await h.message(maya, `confirm ${settlementCode(settlementId)}`);
    expect(h.said()).toEqual(["maya's square with sam."]);
    await h.message(dev, "pay sam 20");
    expect(h.said()).toEqual(["that's more than dev owes. it's $14."]);
    await h.message(dev, "pay sam 4");
    const devReadback = h.last().id;
    h.said();
    await h.react(dev, devReadback);
    expect(h.said()).toEqual(["dev's down to $10 with sam."]);
    await h.message(sam, "pay maya");
    expect(h.said()).toEqual(["you don't owe maya anything."]);
  });

  it("pays live from the payer's own bluff wallet on their 👍, with no link to sign on", async () => {
    h = harness({ payments: "live" });
    await h.join(sam, maya, dev);
    await h.message(sam, "split 42 with maya dev");
    await h.message(maya, "dev owes me 5");
    h.said();
    await h.message(maya, "pay sam 10");
    const readback = h.last().id;
    const [settlement] = h.settlements();
    expect(h.said()).toEqual(["maya, $10 to sam from your bluff wallet. 👍 to send."]);
    expect(settlement).toMatchObject({ rail: "usdc", purpose: "tab", status: "requested", amountCents: 1_000n });
    expect(h.onPayMessage).toHaveBeenCalledWith(expect.objectContaining({
      settlementId: settlement!.id, payerHandle: maya, payeeHandle: sam, purpose: "tab",
    }));
    h.execute.mockResolvedValueOnce({
      ok: true, settlement: { ...settlement!, status: "settled", signature: "SIG" }, signature: "SIG",
      explorerUrl: "https://solscan.io/tx/SIG", remainingCents: 400n,
    });
    // Nobody else's 👍 sends it.
    await h.react(sam, readback);
    await h.react(dev, readback);
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.said()).toEqual([]);
    await h.react(maya, readback);
    expect(h.execute).toHaveBeenCalledWith(expect.objectContaining({
      scope: { app: "telegram", groupId }, settlementId: settlement!.id, actorHandle: maya,
    }));
    expect(h.said()).toEqual(["paid. $10 usdc, maya to sam, on chain. maya's down to $4 with sam.", "https://solscan.io/tx/SIG"]);

    // A payer with no wallet of their own leaves no payment waiting.
    await h.message(dev, "pay maya");
    expect(h.said()).toEqual(["you need a bluff wallet first. fund it once for trades, splits, and sending."]);
    expect(h.settlements()).toHaveLength(1);
  });

  it("answers a live send that's still finalizing, and each refusal in bluff's voice", async () => {
    h = harness({ payments: "live" });
    await h.join(sam, maya, dev);
    await h.message(sam, "split 42 with maya dev");
    h.said();
    const ask = async (text: string, result: ExecutePaymentResult) => {
      await h!.message(maya, text);
      const readback = h!.last().id;
      h!.said();
      h!.execute.mockResolvedValueOnce(result);
      await h!.message(maya, "confirm", { replyTo: readback });
      return h!.said();
    };
    const fail = (code: Extract<ExecutePaymentResult, { ok: false }>["code"]) => ({ ok: false as const, code, message: code });
    expect(await ask("pay sam 1", fail("insufficient_balance"))).toEqual(["not enough usdc in your bluff wallet."]);
    expect(await ask("pay sam 2", fail("balance_changed"))).toEqual(["that tab changed. say pay sam again."]);
    expect(await ask("pay sam 3", fail("signer_paused"))).toEqual(["your bluff wallet's paused. unpause it in setup first."]);
    expect(await ask("pay sam 4", fail("expired"))).toEqual(["that one expired. ask again."]);
    expect(await ask("pay sam 5", fail("over_cap"))).toEqual(["that's over the $500 single-send limit."]);
    expect(await ask("pay sam 6", fail("live_payments_disabled")))
      .toEqual(["on-chain sends aren't enabled on this server yet. pay sam off-app, then say paid sam."]);
    expect(await ask("pay sam 7", fail("not_pending"))).toEqual([]);
    expect(await ask("pay sam 8", fail("relay_failed"))).toEqual(["solana didn't confirm that one. check tabs before you pay again."]);
    expect(await ask("pay sam 9", fail("payee_paused"))).toEqual(["sam's bluff wallet is paused. they need to unpause it first."]);
    expect(await ask("pay sam 10", fail("insufficient_sol"))).toEqual(["not enough sol in your bluff wallet for the recipient account."]);
    expect(await ask("send sam 3", fail("relay_failed"))).toEqual(["solana didn't confirm that one. check before you try again."]);
    await h.message(maya, "send sam 20 for coffee");
    const send = h.settlements().at(-1)!;
    expect(send).toMatchObject({ purpose: "send", rail: "usdc", note: "coffee", amountCents: 2_000n });
    expect(h.said()).toEqual(["maya, $20 to sam for coffee from your bluff wallet. 👍 to send."]);
    h.execute.mockResolvedValueOnce({
      ok: true, settlement: { ...send, status: "submitted", signature: "SIG" }, signature: "SIG", explorerUrl: null, remainingCents: 0n,
    });
    await h.message(maya, "send it", { replyTo: h.last().id });
    expect(h.said()).toEqual(["sent. $20 usdc, maya to sam. waiting on solana to finalize."]);
  });

  it("checks everything a live send needs before it keeps one", async () => {
    h = harness({ payments: "live" });
    await h.join(sam, maya, dev);
    h.said();
    await h.message(maya, "send dev 20");
    expect(h.said()).toEqual(["dev's got no bluff wallet yet. tell dev to set up first."]);
    await h.message(maya, "send sam 500.01");
    expect(h.said()).toEqual(["that's over the $500 single-send limit."]);
    await h.message(maya, "send maya 5");
    expect(h.said()).toEqual(["that's just you. keep it."]);
    expect(h.settlements()).toEqual([]);
    await h.loop.stop();
    h.db.close();
    h = harness({ payments: "live", livePay: false });
    await h.join(sam, maya);
    h.said();
    await h.message(maya, "send sam 20");
    expect(h.said()).toEqual(["on-chain sends aren't enabled on this server yet."]);
    expect(h.settlements()).toEqual([]);
  });

  it("tells a paused wallet from a missing one before keeping a payment, and sends a walletless payer to setup at the 👍", async () => {
    const statuses: Record<string, "active" | "paused" | "missing"> = { [sam]: "paused", [maya]: "active", [jo]: "paused" };
    h = harness({ payments: "live", setupUrl: "https://bluff.example/setup", walletStatus: statuses });
    await h.join(sam, maya, dev, jo);
    h.said();
    await h.message(maya, "send sam 20");
    expect(h.said()).toEqual(["sam's bluff wallet is paused. they need to unpause it first."]);
    await h.message(jo, "send maya 5");
    expect(h.said()).toEqual(["your bluff wallet's paused. unpause it in setup first."]);
    await h.message(maya, "send dev 5");
    expect(h.said()).toEqual(["dev's got no bluff wallet yet. tell dev to set up first."]);
    await h.message(dev, "send maya 5");
    expect(h.said()).toEqual([
      "you need a bluff wallet first. fund it once for trades, splits, and sending.",
      expect.stringMatching(/^https:\/\/t\.me\/BluffBot\?start=\S+$/),
    ]);
    expect(h.settlements()).toEqual([]);

    // A wallet gone between the readback and the 👍: the same setup line and link as at the ask.
    statuses[jo] = "active";
    await h.message(maya, "send jo 5");
    const readback = h.last().id;
    expect(h.said()).toEqual(["maya, $5 to jo from your bluff wallet. 👍 to send."]);
    h.execute.mockResolvedValueOnce({ ok: false, code: "no_payer_wallet", message: "no_payer_wallet" });
    await h.react(maya, readback);
    expect(h.said()).toEqual([
      "you need a bluff wallet first. fund it once for trades, splits, and sending.",
      expect.stringMatching(/^https:\/\/t\.me\/BluffBot\?start=\S+$/),
    ]);
  });

  it("drops a bill on undo by its payer, takes a dispute, and won't drop one partly settled", async () => {
    h = harness();
    await h.join(sam, maya, dev);
    await h.message(sam, "split 84 for dinner with maya dev");
    const bill = h.last().id;
    h.said();
    await h.message(maya, "undo", { replyTo: bill });
    expect(h.said()).toEqual(["only sam can drop that one."]);
    await h.message(maya, "not me", { replyTo: bill });
    expect(h.said()).toEqual(["maya says no. sam, fix it or say undo."]);
    await h.message(sam, "undo", { replyTo: bill });
    expect(h.said()).toEqual(["dropped. $84 for dinner's off the tab."]);
    expect(h.balances()).toEqual([]);

    await h.message(sam, "split 30 with maya");
    const second = h.last().id;
    await h.message(sam, "maya paid me 5");
    h.said();
    await h.message(sam, "undo", { replyTo: second });
    expect(h.said()).toEqual(["too late to drop that one — part of it's already settled."]);
    await h.message(maya, "wrong", { replyTo: second });
    expect(h.said()).toEqual(["too late to drop that one — part of it's already settled."]);

    await h.message(sam, "split 10 with dev");
    h.said();
    await h.message(sam, "drop it");
    expect(h.said()).toEqual(["dropped. $10's off the tab."]);
    // Plain "wrong" and "undo" are chat.
    await h.message(dev, "wrong");
    await h.message(dev, "undo");
    expect(h.said()).toEqual([]);
  });

  it("resolves names only against the group, fails closed, and leaves chat alone", async () => {
    h = harness();
    const maya2 = "100005";
    await h.join(sam, maya, dev);
    await h.message(maya2, "hey", { fallbackName: "maya" });
    h.said();
    await h.message(sam, "split 40 with maya");
    expect(h.said()).toEqual(["which maya? maya …0002 or maya …0005."]);
    await h.message(sam, "split 40 with kev");
    expect(h.said()).toEqual(["who's kev? name someone in this chat."]);
    for (const chat of ["pay attention", "pay kev", "paid kev 20", "nudge kev", "kev owes me 5", "i paid $120 for nvda",
      "nvda split 3:1", "settle it"]) {
      await h.message(sam, chat);
    }
    expect(h.said()).toEqual([]);
    await h.message(sam, "bluff, pay kev");
    expect(h.said()).toEqual(["who's kev? name someone in this chat."]);
    await h.message(sam, "pay 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU 21");
    expect(h.said()).toEqual(["no raw addresses. name someone in this chat."]);
    await h.message(sam, "split 40 with dev", { original: false });
    await h.message(sam, "split 40 with dev\nand maya");
    expect(h.said()).toEqual([]);
    expect(h.balances()).toEqual([]);
  });

  it("changes nothing in a chat not known to be a group", async () => {
    const verify = vi.fn(async () => false);
    h = harness({ tabs: { onGroupVerified: verify } });
    await h.join(sam, maya);
    await h.message(sam, "split 40 with maya");
    expect(h.balances()).toEqual([]);
    expect(verify).toHaveBeenCalledWith(groupId);
    verify.mockResolvedValue(true);
    await h.message(sam, "split 40 with maya");
    expect(h.balances()).toEqual(["maya>sam 2000"]);
  });

  it("shows and changes nothing on an iMessage tab with no way to verify the chat", async () => {
    h = harness({ tabs: { app: "imessage" } });
    await h.join(sam, maya);
    h.said();
    for (const text of ["split 40 with maya", "tabs", "my tab"]) await h.message(sam, text);
    expect(h.said()).toEqual([]);
    expect(h.store.getSnapshot({ app: "imessage", groupId })).toEqual({ expenses: [], balances: [], settlements: [] });
  });
});

describe("sending money in the chat", () => {
  it("sends on paper by 👍, confirm or its code, and never touches the tab", async () => {
    h = harness();
    await h.join(sam, maya, dev);
    await h.message(sam, "split 42 with maya dev");
    h.said();
    const before = h.balances();
    await h.message(maya, "send $20 to sam for coffee");
    const readback = h.last().id;
    const [send] = h.settlements();
    expect(h.said()).toEqual([
      `paper mode. no real money moves.\nmaya, $20 to sam for coffee. 👍 or say confirm ${settlementCode(send!.id)} to send.`,
    ]);
    expect(send).toMatchObject({ purpose: "send", rail: "demo", note: "coffee", payerHandle: maya, payeeHandle: sam });
    expect(h.onPayMessage).toHaveBeenCalledWith(expect.objectContaining({ settlementId: send!.id, purpose: "send", amountCents: 2_000n }));
    // Only the payer: sam's 👍 and dev's "confirm" do nothing.
    await h.react(sam, readback);
    await h.message(dev, "confirm", { replyTo: readback });
    expect(h.said()).toEqual([]);
    await h.react(maya, readback);
    expect(h.said()).toEqual(["sent. $20, maya to sam. for coffee."]);
    // Maya still owes sam her $14: a send isn't a tab payment.
    expect(h.balances()).toEqual(before);
    // A second go on a done send is quiet.
    await h.react(maya, readback);
    expect(h.said()).toEqual([]);

    await h.message(dev, "send maya 5");
    const second = h.settlements().at(-1)!;
    h.said();
    await h.message(dev, `confirm ${settlementCode(second.id)}`);
    expect(h.said()).toEqual(["sent. $5, dev to maya."]);
    expect(h.balances()).toEqual(before);
  });

  it("leaves chat alone: \"send it\" and unknown names stay chat, and an @username never falls back to a name", async () => {
    h = harness();
    await h.join(sam, maya);
    const hi = (await h.message(sam, "lunch?")).messageId;
    h.said();
    for (const chat of ["send it", "send help", "send 20 to nobody", "send kev 20", "send 20 to moon", "call 20", "fade 15",
      "nvda split 3:1", "sol at 200", "i paid 12000 for nvda", "settle it"]) {
      await h.message(sam, chat);
    }
    // "send it" in reply to anything but a waiting payment is chat too.
    await h.message(maya, "send it", { replyTo: hi });
    expect(h.said()).toEqual([]);
    expect(h.settlements()).toEqual([]);
    expect(h.readBeliefs.mock.calls.flatMap(([window]) => window.messages.map((message) => message.text)))
      .toEqual(expect.arrayContaining(["send it", "send help"]));
    await h.message(sam, "bluff, send kev 20");
    expect(h.said()).toEqual(["who's kev? name someone in this chat."]);
    await h.message(sam, "bluff, send @maya 20");
    expect(h.said()).toEqual(["who's that? name someone in this chat."]);
    await h.message(sam, "send 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU 20");
    expect(h.said()).toEqual(["no raw addresses. name someone in this chat."]);
    expect(h.settlements()).toEqual([]);
  });
});

describe("tab commands through the transports", () => {
  it("passes Telegram's /tab and /tab@BluffBot through as Bluff's own command, and another bot's as chat", async () => {
    vi.useRealTimers();
    const telegram = createTelegram("99:offline-test-token", { warn: vi.fn() });
    const me = { id: 99, first_name: "Bluff", username: "BluffBot", is_bot: true };
    telegram.bot.api.config.use(async (_prev, method) => {
      if (method === "getMe") return { ok: true, result: me as never };
      throw new Error(`Unexpected ${method}`);
    });
    await telegram.bot.init();
    const events: InboundEvent[] = [];
    telegram.listen(async (event) => { events.push(event); });
    const group = { id: -123, type: "group", title: "Test" } as const;
    const from = { id: 7, first_name: "Sam", is_bot: false };
    let id = 0;
    const texts = ["/tab", "/tab@BluffBot split 84 with maya", "/tab@OtherBot split 84 with maya", " /tab@OtherBot split 84 with maya",
      "@BluffBot tabs"];
    for (const text of texts) {
      await telegram.bot.handleUpdate({ update_id: ++id, message: { message_id: id, date: 1, chat: group, from, text } });
    }
    const said = events.map((event) => event.kind === "message"
      ? { original: event.original, directed: event.directed, text: event.directedText.trim() } : undefined);
    expect(said).toEqual([
      { original: true, directed: true, text: "/tab" },
      { original: true, directed: true, text: "/tab split 84 with maya" },
      { original: false, directed: false, text: "/tab@OtherBot split 84 with maya" },
      { original: false, directed: false, text: "/tab@OtherBot split 84 with maya" },
      { original: true, directed: true, text: "tabs" },
    ]);
    expect(said.map((event) => event && parseTabCommand(event.text)?.command.kind))
      .toEqual(["group_tabs", "split", undefined, undefined, "group_tabs"]);
  });

  it("verifies an iMessage chat as a group before the tab trusts it, and keeps the old assumption for everything else", async () => {
    const db = new DatabaseSync(":memory:");
    const storage = new IMessageStorage(db);
    let answer: boolean | undefined;
    const client = {
      isGroup: vi.fn(async () => answer), sendMessage: vi.fn(), sendReaction: vi.fn(), typing: vi.fn(), outboxStatus: vi.fn(),
    };
    const { inbound, verifyGroup } = createIMessageTransport(client as never, storage);
    const event = {
      type: "message.received", chatId: "chat_1", messageId: "msg_1", senderHandle: "+14155550001", text: "tabs", media: [],
      textOnly: true, sentAt: 1,
    } as const;
    // Not among messages.dev's newest chats: still treated as a group, as before, but not verified for the tab.
    expect(await inbound(event as never, "evt_1")).toMatchObject({ kind: "message", groupId: "chat_1" });
    expect(await verifyGroup("chat_1")).toBe(false);
    answer = true;
    expect(await verifyGroup("chat_1")).toBe(true);
    expect(storage.verifiedGroup("chat_1")).toBe(true);
    const asked = client.isGroup.mock.calls.length;
    expect(await verifyGroup("chat_1")).toBe(true);
    expect(client.isGroup.mock.calls.length).toBe(asked);
    answer = false;
    expect(await verifyGroup("chat_2")).toBe(false);
    expect(storage.isGroup("chat_2")).toBe(false);
    db.close();
  });
});
