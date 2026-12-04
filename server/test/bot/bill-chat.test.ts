// A lost wager's bill in the chat: the winner's 👍 on its readback opens the loser's line, and the loser's own 👍 or
// "pay" pays it, through the paper executor or the live one.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as turn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventLeg } from "../../src/basket/index.ts";
import { BillStorage } from "../../src/bills/index.ts";
import type { Bill } from "../../src/bills/index.ts";
import { base58 } from "../../src/bills/pay.ts";
import { createBillHandler } from "../../src/bot/bill-chat.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import type { Executor, ExecutorOutcome } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { handleFallback } from "../../src/bot/transport.ts";
import type { ChatTransport, InboundMessage, InboundReaction } from "../../src/bot/transport.ts";
import { billShares } from "../../src/execution/live.ts";
import { reconcile } from "../../src/execution/reconcile.ts";
import { LiveExecutor } from "../../src/execution/run.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { settlementBill } from "../../src/loser-pays/index.ts";
import type { WagerSettlement } from "../../src/loser-pays/index.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { TOKEN_PROGRAM, USDC_MINT } from "../../src/wallets/policy.ts";
import type { SentRecord } from "../../src/wallets/privy.ts";
import { associatedTokenAccount, createSigner } from "../../src/wallets/sign.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import { FAILED_FINAL, fakeChain, fakeJupiter, fakePhoenix, fakeQuotes, fakeSwap, landedAs } from "../execution/fakes.ts";
import { fakePrivy, httpError } from "../wallets/helpers.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const groupId = "group-1";
const sam = "+14155550001";
const maya = "+14155550002";
const jo = "+14155550004";
const address = (handle: string) => base58(createHash("sha256").update(handle).digest());

type Posted = { kind: "send"; text: string; replyTo?: string; id: string; group: string }
  | { kind: "react"; messageId: string; emoji: string };

function harness(options: {
  executor?: Executor;
  /** Telegram numbers Bluff's messages per chat: "1", "2", … in each group. */
  app?: "imessage" | "telegram";
} = {}) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const members = new ChatMembers(db, wallets, new ChatIdentities(db));
  const bills = new BillStorage(db);
  const logger = { warn: vi.fn(), info: vi.fn() };
  const posted: Posted[] = [];
  let nextId = 1;
  const perGroup = new Map<string, number>();
  const telegram = options.app === "telegram";
  const transport: ChatTransport = {
    app: options.app ?? "imessage",
    cardFormat: "text",
    limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
    send: async (group, text, { replyTo }) => {
      const count = (perGroup.get(group) ?? 0) + 1;
      perGroup.set(group, count);
      const id = telegram ? String(count) : `bluff-${nextId++}`;
      posted.push({ kind: "send", text, replyTo, id, group });
      return id;
    },
    react: async (_group, messageId, emoji) => { posted.push({ kind: "react", messageId, emoji }); },
    typing: async () => {},
  };
  const identities = new ChatIdentities(db);
  const boot = (executor: Executor) => createChatLoop({
    transport, storage, members, identities, wallets, executor, bills: createBillHandler({ bills, logger }),
    catalog: recordedCatalog(), readBeliefs: async () => [], readMarkets: async () => [], logger, random: () => 0,
    setupUrl: "https://bluff.example/setup",
  });
  let loop = boot(options.executor ?? new PaperExecutor(db));
  let event = 0;
  /** Delivers an event and lets Bluff's paced replies go out. */
  const settle = async (done: Promise<void>) => {
    await vi.advanceTimersByTimeAsync(30_000);
    await done;
  };
  const message = async (handle: string, text: string, extra: Partial<InboundMessage> = {}) => {
    const id = extra.messageId ?? `msg-${++event}`;
    const inbound: InboundMessage = {
      kind: "message", eventId: `event-${id}`, groupId, messageId: id, handle, fallbackName: handleFallback(handle),
      text, media: [], original: true, at: Date.now(), directed: false, directedText: text, ...extra,
    };
    await settle(loop.receive(inbound));
    return inbound;
  };
  /** Delivers an event again, exactly as before. */
  const redeliver = (inbound: InboundMessage | InboundReaction) => settle(loop.receive(inbound));
  const react = async (handle: string, messageId: string, emoji = "👍", extra: Partial<InboundReaction> = {}) => {
    const inbound: InboundReaction = {
      kind: "reaction", eventId: `event-reaction-${++event}`, groupId, messageId, handle,
      fallbackName: handleFallback(handle), emoji, added: true, at: Date.now(), ...extra,
    };
    await settle(loop.receive(inbound));
    return inbound;
  };
  const fund = (handle: string) => {
    wallets.saveMember({ handle, privyUserId: `p${handle}`, walletId: `w${handle}`, address: address(handle) }, start);
    wallets.setSigner(handle, "active", start);
  };
  /** Everyone says their name, so Bluff's record has one for each. */
  const join = async (...names: [string, string][]) => {
    for (const [handle, name] of names) await message(handle, `call me ${name}`);
  };
  let bet = 0;
  /**
   * A lost wager's bill as the tracker stores it: the wager's line, the bill in draft, and its readback posted as a reply
   * to the line and bound. Returns the bill, the wager's line and the readback's ID.
   */
  const lostBet = async (winner: string, loser: string, dollars: number) => {
    const source = await message(winner, `settled up ${++bet}`);
    const bill = settlementBill({
      billId: `wager-w${bet}`, wager: { groupId, sourceMessageId: source.messageId }, conditionTrue: true, winnerHandle: winner,
      loserHandle: loser, amount: BigInt(dollars) * 1_000_000n, description: "dinner",
    } as unknown as WagerSettlement);
    bills.create(bill, transport.app, Date.now());
    const readback = await transport.send(groupId, `${loser} lost. 👍 to send the bill.`, { replyTo: source.messageId }, new AbortController().signal);
    bills.postReadback(bill.id, bill.revision, readback, Date.now());
    return { bill, source, readback };
  };
  const sends = () => posted.filter((item) => item.kind === "send");
  const since = (count: number) => sends().slice(count);
  const paid = () => db.prepare("SELECT handle, ref, amount_micros FROM paper_executions WHERE kind = 'share'").all();
  return {
    db, logger, posted, message, react, redeliver, fund, join, lostBet, sends, since, paid, bills, wallets, identities, storage,
    get loop() {
      return loop;
    },
    /** The process stops, with anything in flight left hanging, and starts again on the same database. */
    async restart(executor: Executor = new PaperExecutor(db)) {
      await loop.stop();
      loop = boot(executor);
    },
  };
}

let h: ReturnType<typeof harness> | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
});

afterEach(async () => {
  await h?.loop.stop();
  h?.db.close();
  h = undefined;
  vi.useRealTimers();
});

describe("a bill in the chat", () => {
  async function drafted(fundsOf = [sam, maya]) {
    h = harness();
    for (const handle of fundsOf) h.fund(handle);
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    return { h, ...await h.lostBet(sam, maya, 30) };
  }

  it("ignores anyone else's 👍 on the readback, and opens the loser's line on the winner's, as a reply to the bet", async () => {
    const { h, bill, source, readback } = await drafted();
    expect(bill).toEqual({
      id: "wager-w1", groupId, revision: 1, payerId: sam, debtorId: maya, amount: 30_000_000n, sourceMessageId: source.messageId,
    });
    const before = h.sends().length;
    await h.react(maya, readback);
    await h.message(jo, "yes", { replyTo: readback });
    expect(h.since(before)).toEqual([]);

    await h.react(sam, readback);
    expect(h.logger.warn).not.toHaveBeenCalledWith("bill step failed", expect.anything());
    expect(h.since(before).map(({ text, replyTo }) => [text, replyTo])).toEqual([["maya, you're $30 to sam. 👍 to pay.", source.messageId]]);
    expect(h.bills.get(bill.id)?.status).toBe("settling");
  });

  it("takes the winner's threaded \"yes\" too", async () => {
    const { h, source, readback } = await drafted();
    const before = h.sends().length;
    await h.message(sam, "yes", { replyTo: readback });
    expect(h.since(before)[0]).toMatchObject({ text: "maya, you're $30 to sam. 👍 to pay.", replyTo: source.messageId });
  });

  it("gives a loser with no wallet the Solana Pay link to the winner instead", async () => {
    const { h, source, readback } = await drafted([sam]);
    const before = h.sends().length;
    await h.react(sam, readback);
    expect(h.since(before).map(({ text, replyTo }) => [text, replyTo])).toEqual([
      ["maya, you're $30 to sam. tap to pay.", source.messageId],
      [expect.stringMatching(new RegExp(`^solana:${address(sam)}\\?amount=30&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&reference=\\w+&label=Bluff&message=bluff%20bill$`)), undefined],
    ]);
  });

  it("pays the loser's own 👍 or \"pay\", says the paper line, 👀s it, and pays once", async () => {
    const { h, source, readback } = await drafted();
    await h.react(sam, readback);
    const line = h.sends().at(-1)!;
    const before = h.sends().length;

    await h.react(jo, line.id);
    await h.react(sam, line.id);
    expect(h.paid()).toEqual([]);
    await h.react(maya, line.id);
    expect(h.paid()).toEqual([{ handle: maya, ref: expect.stringMatching(/#1$/), amount_micros: 30_000_000 }]);
    expect(h.posted.at(-2)).toEqual({ kind: "react", messageId: line.id, emoji: "👀" });
    expect(h.since(before).map(({ text, replyTo }) => [text, replyTo])).toEqual([["paper mode. no real money moves.", source.messageId]]);

    await h.message(maya, "pay");
    await h.react(maya, line.id);
    expect(h.paid()).toHaveLength(1);
    expect(h.bills.get("wager-w1")?.status).toBe("settled");
  });

  it("takes \"pay\" without a reply only when the member has exactly one open line", async () => {
    h = harness();
    for (const handle of [sam, maya, jo]) h.fund(handle);
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    const first = await h.lostBet(sam, maya, 30);
    await h.react(sam, first.readback);
    const toSam = h.sends().at(-1)!;
    const second = await h.lostBet(jo, maya, 20);
    await h.react(jo, second.readback);
    expect(h.sends().at(-1)!.text).toBe("maya, you're $20 to jo. 👍 to pay.");

    await h.message(maya, "pay");
    expect(h.paid()).toEqual([]);
    await h.message(maya, "pay", { replyTo: toSam.id });
    expect(h.paid()).toEqual([{ handle: maya, ref: expect.any(String), amount_micros: 30_000_000 }]);
    await h.message(maya, "Pay!");
    expect(h.paid()).toEqual([
      { handle: maya, ref: expect.any(String), amount_micros: 30_000_000 },
      { handle: maya, ref: expect.any(String), amount_micros: 20_000_000 },
    ]);
  });

  it("points a \"pay\" on the readback or the bet to the member's own line, and moves nothing", async () => {
    const { h, source, readback } = await drafted();
    await h.react(sam, readback);
    const before = h.sends().length;
    const onReadback = await h.message(maya, "pay", { replyTo: readback });
    const onBet = await h.message(maya, "pay", { replyTo: source.messageId });
    expect(h.paid()).toEqual([]);
    expect(h.since(before).map(({ text, replyTo }) => [text, replyTo])).toEqual([
      ["reply pay or 👍 on your share line above.", onReadback.messageId],
      ["reply pay or 👍 on your share line above.", onBet.messageId],
    ]);
    // The winner has no line of their own, so their "pay" on the readback gets nothing.
    await h.message(sam, "pay", { replyTo: readback });
    expect(h.since(before)).toHaveLength(2);
  });

  it("posts the executor's outcome line when a share doesn't go through", async () => {
    const payShare = vi.fn(async (): Promise<ExecutorOutcome> => ({ kind: "failed" }));
    h = harness({ executor: { callBasket: vi.fn(), payShare } });
    h.fund(sam);
    h.fund(maya);
    await h.join([sam, "sam"], [maya, "maya"]);
    const { source, readback } = await h.lostBet(sam, maya, 30);
    await h.react(sam, readback);
    await h.message(maya, "pay");
    expect(payShare).toHaveBeenCalledOnce();
    expect(h.sends().at(-1)).toMatchObject({ text: "didn't go through. nothing moved.", replyTo: source.messageId });
  });

  it("asks a winner with no wallet to set one up instead of confirming", async () => {
    const { h, bill, readback } = await drafted([maya]);
    await h.react(sam, readback);
    expect(h.sends().slice(-2).map(({ text }) => text)).toEqual([
      "one link, once. then it's all in here.", "https://bluff.example/setup",
    ]);
    expect(h.bills.get(bill.id)?.status).toBe("draft");
  });

  it("opens the line of a bill left confirmed with none open on the winner's 👍 again, once", async () => {
    const { h, bill, readback } = await drafted();
    // A step failed between confirming and opening: the bill is confirmed and nothing is open.
    h.db.prepare("UPDATE splits SET status = 'confirmed' WHERE id = ?").run(bill.id);
    const before = h.sends().length;
    await h.react(maya, readback);
    expect(h.since(before)).toEqual([]);
    await h.react(sam, readback);
    expect(h.since(before).map(({ text }) => text)).toEqual(["maya, you're $30 to sam. 👍 to pay."]);
    await h.react(sam, readback);
    expect(h.since(before)).toHaveLength(1);
  });
});

describe("confirmations", () => {
  /** sam won $30 off maya and sent the bill: maya's line is posted. */
  async function line(options: Parameters<typeof harness>[0] = {}) {
    h = harness(options);
    for (const handle of [sam, maya, jo]) {
      h.fund(handle);
      // On Telegram each member's chat identity is bound to their phone.
      if (options.app === "telegram") h.identities.link(h.identities.issue("telegram", handle, Date.now(), "web"), handle, Date.now());
    }
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    const { source, readback } = await h.lostBet(sam, maya, 30);
    await h.react(sam, readback);
    const mayaLine = h.sends().at(-1)!;
    expect(mayaLine.text).toBe("maya, you're $30 to sam. 👍 to pay.");
    return { h, source, mayaLine };
  }
  let made = 0;
  const said = (handle: string, text: string, extra: Partial<InboundMessage> = {}): InboundMessage => {
    const id = extra.messageId ?? `late-${++made}`;
    return {
      kind: "message", eventId: `event-${id}`, groupId, messageId: id, handle, fallbackName: handleFallback(handle), text,
      media: [], original: true, at: Date.now(), directed: false, directedText: text, ...extra,
    };
  };
  const hanging = () => ({ callBasket: vi.fn(), payShare: vi.fn<Executor["payShare"]>(() => new Promise(() => {})) });

  it("never confirms a readback in one group with a 👍 on the same message ID in another (Telegram IDs are per chat)", async () => {
    h = harness({ app: "telegram" });
    for (const handle of [sam, maya]) h.identities.link(h.identities.issue("telegram", handle, Date.now(), "web"), handle, Date.now());
    h.fund(sam);
    await h.join([sam, "sam"], [maya, "maya"]);
    const { readback } = await h.lostBet(sam, maya, 30);
    const before = h.sends().length;
    await h.react(sam, readback, "👍", { groupId: "group-2" });
    await h.message(sam, "yes", { groupId: "group-2", replyTo: readback });
    expect(h.since(before).filter((item) => item.group === groupId)).toEqual([]);
    expect(h.db.prepare("SELECT status FROM splits").all()).toEqual([{ status: "draft" }]);
    await h.react(sam, readback);
    expect(h.sends().at(-2)!.text).toBe("maya, you're $30 to sam. tap to pay.");
  });

  it("takes confirming words only from the member's own typed message: a forward or a caption confirms nothing", async () => {
    h = harness();
    for (const handle of [sam, maya]) h.fund(handle);
    await h.join([sam, "sam"], [maya, "maya"]);
    const { readback } = await h.lostBet(sam, maya, 30);
    const media = [{ url: "https://files.messages.example/p.jpg", mimeType: "image/png" }];
    await h.message(sam, "yes", { replyTo: readback, original: false });
    await h.message(sam, "yes", { replyTo: readback, original: false, media });
    expect(h.db.prepare("SELECT status FROM splits").get()).toEqual({ status: "draft" });
    await h.message(sam, "yes", { replyTo: readback });
    const mayaLine = h.sends().at(-1)!;
    const forwarded = await h.message(maya, "pay", { replyTo: mayaLine.id, original: false });
    await h.message(maya, "pay", { original: false });
    expect(h.paid()).toEqual([]);
    // Still chatter for the reader.
    expect(h.db.prepare("SELECT text FROM messages WHERE messageId = ?").get(forwarded.messageId)).toEqual({ text: "pay" });
    await h.message(maya, "pay", { replyTo: mayaLine.id });
    expect(h.paid()).toHaveLength(1);
  });

  it("does nothing with a bare \"pay\" while two lines are open, even on a redelivery after one is paid", async () => {
    h = harness();
    for (const handle of [sam, maya, jo]) h.fund(handle);
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    const first = await h.lostBet(sam, maya, 30);
    await h.react(sam, first.readback);
    const toSam = h.sends().at(-1)!;
    const second = await h.lostBet(jo, maya, 20);
    await h.react(jo, second.readback);

    const bare = await h.message(maya, "pay");
    expect(h.paid()).toEqual([]);
    await h.message(maya, "pay", { replyTo: toSam.id });
    expect(h.paid()).toHaveLength(1);
    // Now only one line is open, but this event was already decided: nothing.
    await h.redeliver(bare);
    expect(h.paid()).toHaveLength(1);
  });

  it("never matches a delayed bare \"pay\" to a line posted after it was sent", async () => {
    const { h } = await line();
    const [open] = h.bills.openLines({ app: "imessage", groupId }, maya);
    await h.redeliver(said(maya, "pay", { at: open!.postedAt! - 1 }));
    // Sent at the same moment: the order can't be told.
    await h.redeliver(said(maya, "pay", { at: open!.postedAt! }));
    expect(h.paid()).toEqual([]);
    await h.message(maya, "pay");
    expect(h.paid()).toEqual([{ handle: maya, ref: expect.any(String), amount_micros: 30_000_000 }]);
  });

  it("orders a bare \"pay\" on Telegram by message ID, not by its whole-second time", async () => {
    const { h, mayaLine } = await line({ app: "telegram" });
    await h.redeliver(said(maya, "pay", { messageId: String(Number(mayaLine.id) - 1), at: Date.now() + 5_000 }));
    expect(h.paid()).toEqual([]);
    await h.redeliver(said(maya, "pay", { messageId: String(Number(mayaLine.id) + 50) }));
    expect(h.paid()).toHaveLength(1);
  });

  it("finishes a payment a stop interrupted under the same confirmation, once", async () => {
    const executor = hanging();
    const { h, mayaLine } = await line({ executor });
    const pay = said(maya, "pay", { replyTo: mayaLine.id });
    void h.loop.receive(pay);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(executor.payShare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ handle: maya, resumed: false }));
    const { confirmationId } = executor.payShare.mock.calls[0]![0];

    await h.restart();
    await h.redeliver(pay);
    expect(h.db.prepare("SELECT confirmation_id, handle FROM paper_executions").all()).toEqual([{ confirmation_id: confirmationId, handle: maya }]);
    const before = h.sends().length;
    await h.redeliver(pay);
    expect(h.paid()).toHaveLength(1);
    expect(h.since(before)).toEqual([]);
    expect(h.db.prepare("SELECT count(*) AS count FROM money_confirmations WHERE kind = 'share'").get()).toEqual({ count: 1 });
  });

  it("reconciles a payment that went out before a stop kept its outcome from being recorded", async () => {
    const payShare = vi.fn<Executor["payShare"]>(async () => ({ kind: "done" }));
    const { h, mayaLine } = await line({ executor: { callBasket: vi.fn(), payShare } });
    const settle = vi.spyOn(h.bills, "settlePayment").mockImplementationOnce(() => { throw new Error("stopped"); });
    const pay = await h.message(maya, "pay", { replyTo: mayaLine.id });
    expect(h.logger.warn).toHaveBeenCalledWith("bill step failed", { groupId });
    await h.redeliver(pay);
    expect(payShare.mock.calls.map(([payment]) => payment.resumed)).toEqual([false, true]);
    expect(payShare.mock.calls[1]![0].confirmationId).toBe(payShare.mock.calls[0]![0].confirmationId);
    expect(settle).toHaveBeenLastCalledWith(expect.any(String), payShare.mock.calls[0]![0].confirmationId, "paid", expect.any(Number));
    await h.redeliver(pay);
    expect(payShare).toHaveBeenCalledTimes(2);
  });

  it("keeps an ambiguous payment frozen: another 👍 confirms nothing", async () => {
    const ambiguous = vi.fn<Executor["payShare"]>(async () => ({ kind: "ambiguous" }));
    const { h, mayaLine } = await line({ executor: { callBasket: vi.fn(), payShare: ambiguous } });
    await h.message(maya, "pay", { replyTo: mayaLine.id });
    expect(h.sends().at(-1)!.text).toBe("not sure that went through. checking.");
    await h.react(maya, mayaLine.id);
    expect(ambiguous).toHaveBeenCalledOnce();
  });

  it("lets a member confirm again after a failed payment, and pays at most once", async () => {
    const payShare = vi.fn<Executor["payShare"]>()
      .mockResolvedValueOnce({ kind: "insufficient_funds" }).mockResolvedValue({ kind: "done" });
    const { h, mayaLine } = await line({ executor: { callBasket: vi.fn(), payShare } });
    await h.message(maya, "pay", { replyTo: mayaLine.id });
    expect(h.sends().at(-1)!.text).toBe("that's more than you've got. add money or call less.");
    const thumbs = await h.react(maya, mayaLine.id);
    expect(h.posted.at(-1)).toEqual({ kind: "react", messageId: thumbs.messageId, emoji: "👀" });
    await h.message(maya, "pay", { replyTo: mayaLine.id });
    await h.react(maya, mayaLine.id);
    expect(payShare).toHaveBeenCalledTimes(2);
    expect(payShare.mock.calls[1]![0].confirmationId).not.toBe(payShare.mock.calls[0]![0].confirmationId);
  });

  describe("a share paid live", () => {
    // The live executor on the chat's own database, with Privy and the RPC stood in for. What lands
    // under a signature is decoded from exactly the transaction Privy was handed.
    function live(h: ReturnType<typeof harness>) {
      const privy = fakePrivy();
      const chain = fakeChain();
      const execution = new ExecutionStorage(h.db);
      const shares = billShares(h.bills, h.identities);
      let sent = 0;
      /** Privy's send: by default it lands. `then` decides what Privy answers after the chain has it. */
      const send = (then: (hash: string) => Promise<{ hash: string }> = async (hash) => ({ hash })) =>
        async (_wallet: string, input: unknown) => {
          const { transaction } = input as { transaction: string };
          const hash = `share-sig-${++sent}`;
          chain.state.transactions.set(hash, landedAs(transaction));
          const reference = landedAs(transaction).instructions.at(-1)!.accounts[4]!;
          chain.state.byAddress.set(reference, [hash]);
          return then(hash);
        };
      privy.signAndSendTransaction.mockImplementation(send());
      const executor = () => new LiveExecutor({
        db: h.db, wallets: h.wallets, execution, shares, basket: () => undefined,
        signer: createSigner({ storage: h.wallets, privy: privy.sdk, authorizationKey: "test-key", logger: h.logger }),
        chain: chain.chain, phoenix: fakePhoenix(), jupiter: fakeJupiter(address(maya), () => ({}) as EventLeg).jupiter, swap: fakeSwap,
        quotes: fakeQuotes, findSent: vi.fn(async () => null), actionReceipt: vi.fn(async () => ({ status: "pending", signatures: [] })),
        logger: h.logger,
      });
      /** Privy's record of a send, as reconciling reads it: none by default. */
      const findSent = vi.fn<(referenceId: string) => Promise<SentRecord | null>>(async () => null);
      const settle = () => reconcile({
        wallets: h.wallets, execution, shares, chain: chain.chain, jupiter: fakeJupiter(address(maya), () => ({}) as EventLeg).jupiter,
        findSent, actionReceipt: vi.fn(async () => ({ status: "pending", signatures: [] })), logger: h.logger,
      });
      return { privy, chain, execution, executor, send, settle, findSent };
    }

    /**
     * Delivers an event and waits for it, moving the fake clock along between real turns of the event
     * loop: deriving token accounts is real async work, so a fixed advance can finish before it does.
     */
    const deliver = async (h: ReturnType<typeof harness>, event: InboundMessage) => {
      let finished = false;
      const done = h.loop.receive(event).finally(() => { finished = true; });
      for (let turns = 0; !finished && turns < 500; turns++) {
        await turn();
        await vi.advanceTimersByTimeAsync(500);
      }
      await done;
      return event;
    };
    /** Waits, the same way, until `ready` holds. */
    const until = async (ready: () => boolean) => {
      for (let turns = 0; !ready() && turns < 500; turns++) {
        await turn();
        await vi.advanceTimersByTimeAsync(500);
      }
      expect(ready()).toBe(true);
    };

    const mayaShare = (h: ReturnType<typeof harness>) => h.db.prepare(`
      SELECT reference, confirmationId, ambiguousAt IS NOT NULL AS ambiguous, paidAt IS NOT NULL AS paid
      FROM payment_requests WHERE memberId = ?
    `).get(maya) as { reference: string; confirmationId: number | null; ambiguous: number; paid: number };

    it("claims, sends exactly maya's $30 from her own account to sam's, lands, and marks it paid with the landing", async () => {
      const { h, mayaLine } = await line();
      const { privy, chain, execution, executor } = live(h);
      await h.restart(executor());
      const markPaid = vi.spyOn(h.bills, "markPaid");
      const inside: boolean[] = [];
      const original = BillStorage.prototype.markPaid;
      markPaid.mockImplementation(function (this: BillStorage, reference: string, now: number) {
        inside.push(h.db.isTransaction);
        return original.call(this, reference, now);
      });
      const pay = await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));

      expect(privy.signAndSendTransaction).toHaveBeenCalledOnce();
      expect(privy.signAndSendTransaction.mock.calls[0]![0]).toBe(`w${maya}`);
      // The one transfer Privy was handed: $30 of USDC from maya's own account, by maya, to sam's, with the reference.
      const [transfer, ...others] = chain.state.transactions.get("share-sig-1")!.instructions.filter((ix) => ix.program === TOKEN_PROGRAM);
      expect(others).toEqual([]);
      expect(transfer!.accounts).toEqual([
        await associatedTokenAccount(address(maya), USDC_MINT), USDC_MINT, await associatedTokenAccount(address(sam), USDC_MINT),
        address(maya), mayaShare(h).reference,
      ]);
      expect(new DataView(transfer!.data.buffer).getBigUint64(1, true)).toBe(30_000_000n);
      const { reference, confirmationId } = mayaShare(h);
      const [step] = execution.steps(confirmationId!);
      expect(step).toMatchObject({ kind: "share", landing: "landed", signature: "share-sig-1" });
      // Paid with its landing, inside the one transaction that recorded it.
      expect(markPaid.mock.calls[0]?.[0]).toBe(reference);
      expect(inside[0]).toBe(true);
      expect(mayaShare(h)).toMatchObject({ paid: 1, ambiguous: 0 });
      expect(h.posted.at(-1)).toEqual({ kind: "react", messageId: pay.messageId, emoji: "👀" });
      // Paid once: another "pay" or 👍 signs nothing.
      await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));
      await h.react(maya, mayaLine.id);
      expect(privy.signAndSendTransaction).toHaveBeenCalledOnce();
    });

    it("says ambiguous when Privy's answer is lost, keeps the share frozen, and marks it paid once reconciling proves it", async () => {
      const { h, mayaLine } = await line();
      const { privy, executor, send, settle } = live(h);
      await h.restart(executor());
      privy.signAndSendTransaction.mockImplementationOnce(send(async () => { throw new Error("socket hang up"); }));
      await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));
      expect(h.sends().at(-1)!.text).toBe("not sure that went through. checking.");
      expect(mayaShare(h)).toMatchObject({ ambiguous: 1, paid: 0 });
      // Frozen: maya's 👍 confirms nothing while it's unknown.
      await h.react(maya, mayaLine.id);
      expect(privy.signAndSendTransaction).toHaveBeenCalledOnce();

      expect(await settle()).toMatchObject({ settled: 1 });
      expect(mayaShare(h)).toMatchObject({ paid: 1 });
      expect(privy.signAndSendTransaction).toHaveBeenCalledOnce();
    });

    it("reopens a share Privy refused for a new confirmation, then pays it once", async () => {
      const { h, mayaLine } = await line();
      const { privy, chain, executor } = live(h);
      await h.restart(executor());
      privy.signAndSendTransaction.mockRejectedValueOnce(httpError(400, "bad request"));
      await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));
      expect(h.sends().at(-1)!.text).toBe("didn't go through. nothing moved.");
      expect(mayaShare(h)).toMatchObject({ confirmationId: null, paid: 0 });
      const first = privy.signAndSendTransaction.mock.calls.length;

      await h.react(maya, mayaLine.id);
      expect(mayaShare(h)).toMatchObject({ paid: 1 });
      await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));
      expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(first + 1);
      expect([...chain.state.transactions.keys()]).toHaveLength(1);
    });

    it("frees a share a stop left unrecorded once reconciling proves it failed, then pays a new confirmation once", async () => {
      const { h, mayaLine } = await line();
      const { privy, chain, executor, send, settle, findSent } = live(h);
      await h.restart(executor());
      // Privy took it and it failed at finalized, but the process stops before Privy's answer comes back.
      privy.signAndSendTransaction.mockImplementationOnce(send((hash) => {
        chain.state.statuses.set(hash, FAILED_FINAL);
        return new Promise(() => {});
      }));
      void h.loop.receive(said(maya, "pay", { replyTo: mayaLine.id }));
      await until(() => privy.signAndSendTransaction.mock.calls.length === 1);
      const claimed = mayaShare(h);
      expect(claimed).toMatchObject({ ambiguous: 0, paid: 0 });
      expect(claimed.confirmationId).not.toBeNull();

      await h.restart(executor());
      findSent.mockResolvedValue({ hash: "share-sig-1", status: "execution_reverted" });
      expect(await settle()).toMatchObject({ settled: 1 });
      expect(mayaShare(h)).toMatchObject({ confirmationId: null, paid: 0 });

      await h.react(maya, mayaLine.id);
      expect(mayaShare(h)).toMatchObject({ paid: 1 });
      expect(mayaShare(h).confirmationId).not.toBe(claimed.confirmationId);
      await h.react(maya, mayaLine.id);
      await deliver(h, said(maya, "pay", { replyTo: mayaLine.id }));
      expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(2);
    });

    it("reconciles a payment a stop interrupted instead of signing it again", async () => {
      const { h, mayaLine } = await line();
      const { privy, executor, send } = live(h);
      await h.restart(executor());
      // Privy took it and the chain has it, but the process stops before Privy's answer comes back.
      privy.signAndSendTransaction.mockImplementationOnce(send(() => new Promise(() => {})));
      const pay = said(maya, "pay", { replyTo: mayaLine.id });
      void h.loop.receive(pay);
      await until(() => privy.signAndSendTransaction.mock.calls.length === 1);

      await h.restart(executor());
      await deliver(h, pay);
      expect(privy.signAndSendTransaction).toHaveBeenCalledOnce();
      expect(mayaShare(h)).toMatchObject({ paid: 1 });
      expect(h.posted.at(-1)).toEqual({ kind: "react", messageId: pay.messageId, emoji: "👀" });
    });
  });
});

describe("a bill split an older build stored", () => {
  // A row as the bill-split build wrote it: sam paid $90 for himself, maya and jo, and his readback is posted.
  function legacy(h: ReturnType<typeof harness>, status: "draft" | "settling") {
    const big = (micros: bigint) => ({ $bigint: String(micros) });
    const data = JSON.stringify({
      id: "old", groupId, revision: 1, source: "chat", payerId: sam, memberIds: [sam, maya, jo], mode: "even", openSeats: 0,
      items: [{ id: "1", line: 0, label: "dinner", amount: big(90_000_000n) }], claims: {}, tax: big(0n), tip: big(0n),
      tipBps: null, fees: big(0n), total: big(90_000_000n), merchant: null, sourceMessageId: "msg-old",
    });
    h.db.prepare(`INSERT INTO splits (id, app, groupId, revision, status, readbackMessageId, data, updatedAt)
      VALUES ('old', 'imessage', ?, 1, ?, 'old-readback', ?, ?)`).run(groupId, status, data, Date.now());
    h.db.prepare(`INSERT INTO posted_messages (app, groupId, messageId, splitId, revision, reference)
      VALUES ('imessage', ?, 'old-readback', 'old', 1, NULL)`).run(groupId);
  }

  it("reads as a bill with no single debtor, and the payer's 👍 on its readback opens nothing", async () => {
    h = harness();
    for (const handle of [sam, maya, jo]) h.fund(handle);
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    legacy(h, "draft");
    expect(h.bills.get("old")?.bill).toEqual({
      id: "old", groupId, revision: 1, payerId: sam, debtorId: null, amount: 90_000_000n, sourceMessageId: "msg-old",
    });
    const before = h.sends().length;
    await h.react(sam, "old-readback");
    expect(h.since(before)).toEqual([]);
    expect(h.bills.get("old")?.status).toBe("draft");
  });

  it("still pays a share it had already opened, when its member confirms their posted line", async () => {
    h = harness();
    for (const handle of [sam, maya, jo]) h.fund(handle);
    await h.join([sam, "sam"], [maya, "maya"], [jo, "jo"]);
    legacy(h, "settling");
    h.db.prepare(`INSERT INTO payment_requests (reference, splitId, revision, groupId, memberId, inChat, recipient, mint, amount,
      createdAt, messageId, postedAt) VALUES ('ref-old', 'old', 1, ?, ?, 1, ?, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', '30000000', ?, 'old-line', ?)`)
      .run(groupId, maya, address(sam), Date.now(), Date.now());
    h.db.prepare(`INSERT INTO posted_messages (app, groupId, messageId, splitId, revision, reference)
      VALUES ('imessage', ?, 'old-line', 'old', 1, 'ref-old')`).run(groupId);
    await h.react(maya, "old-line");
    expect(h.paid()).toEqual([{ handle: maya, ref: "ref-old#1", amount_micros: 30_000_000 }]);
  });
});

describe("shared tables", () => {
  it("opens a database that has the bill and wallet tables, in either order", () => {
    for (const order of [["wallets", "bills", "bot"], ["bot", "bills", "wallets"]]) {
      const db = new DatabaseSync(":memory:");
      try {
        for (const part of order) {
          if (part === "wallets") new WalletStorage(db);
          if (part === "bills") new BillStorage(db);
          if (part === "bot") new BotStorage(db);
        }
        expect(() => new BotStorage(db)).not.toThrow();
        expect(() => new BillStorage(db)).not.toThrow();
      } finally {
        db.close();
      }
    }
  });
});

// The bill a settled wager goes out as.
it("sends a lost wager as a bill from the loser to the winner, for exactly the amount", () => {
  const bill: Bill = settlementBill({
    billId: "wager-w9", wager: { groupId, sourceMessageId: "msg-bet" }, winnerHandle: sam, loserHandle: maya, amount: 25_000_000n,
  } as unknown as WagerSettlement);
  expect(bill).toEqual({
    id: "wager-w9", groupId, revision: 1, payerId: sam, debtorId: maya, amount: 25_000_000n, sourceMessageId: "msg-bet",
  });
});
