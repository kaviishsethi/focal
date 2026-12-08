// A member's 1:1 chat with focal: their own investing line, beside the group they're in, on one loop and one database.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Belief } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { parseCall, parseDmCommand, parseInvest } from "../../src/bot/commands.ts";
import { beliefPortfolio, cappedHistory, dmConfig, dmPortfolioBuilder } from "../../src/bot/dm.ts";
import type { PortfolioBuilder } from "../../src/bot/dm.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { readGroupState } from "../../src/bot/group-state.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import type { LoopDeps } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { ChatSendError, chatTarget, dmGroupId, handleFallback, isDmGroup } from "../../src/bot/transport.ts";
import type { ChatTransport, InboundMessage, InboundReaction } from "../../src/bot/transport.ts";
import { dmLines, receiptsLine } from "../../src/bot/voice.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { buildBoard, buildReceipt } from "../../src/http/public-api.ts";
import { createReceiptService } from "../../src/receipts/index.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import { SocialStorage } from "../../src/social/index.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const day = 24 * 3_600_000;
const sam = "+14155550001";
const maya = "+14155550002";
const group = "group-1";
const samDm = dmGroupId("imessage", sam);
const paper = "paper mode. no real money moves.";
const quote = "lol jensen's cooking again, i'm not selling";

/** Takes on the recorded catalog's subjects that each get a card. */
const takes: Record<string, string> = {
  [quote]: "NVIDIA", "solana rips this week": "Solana", "tesla to the moon": "Tesla", "apple's back": "Apple",
  "btc runs": "BTC",
};

/** A belief for every message that's one of `takes`, in whichever chat it was said. */
function beliefs(window: ChatWindow): Belief[] {
  return window.messages.filter((message) => Object.hasOwn(takes, message.text)).map((source) => ({
    kind: "price", id: `belief-${source.messageId}`, groupId: window.groupId, memberId: source.memberId,
    messageIds: [source.messageId], quote: source.text, subject: takes[source.text]!, ticker: null,
    assetClass: takes[source.text] === "Solana" || takes[source.text] === "BTC" ? "crypto" : "equity",
    direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: source.at,
  }) satisfies Belief);
}

function harness(options: { app?: "imessage" | "telegram"; deps?: Partial<LoopDeps> } = {}) {
  const app = options.app ?? "imessage";
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const identities = new ChatIdentities(db);
  const members = new ChatMembers(db, wallets, identities);
  const social = new SocialStorage(db);
  const execution = new ExecutionStorage(db);
  const catalog = recordedCatalog();
  const receipts = createReceiptService({ db, env: {}, logger: { warn: vi.fn() }, loadSigner: async () => null });
  const logger = { warn: vi.fn(), info: vi.fn() };
  const posted: { groupId: string; text: string; replyTo?: string; link?: boolean; id: string }[] = [];
  let nextId = 1;
  const transport: ChatTransport = {
    app,
    cardFormat: app === "telegram" ? "html" : "text",
    limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
    send: vi.fn(async (groupId, text, { replyTo, link }) => {
      // Telegram's message IDs grow within a chat, which is how it orders a call after a card.
      const id = app === "telegram" ? String(1_000 + nextId++) : `focal-${nextId++}`;
      posted.push({ groupId, text, replyTo, link, id });
      return id;
    }),
    react: async () => {},
    typing: async () => {},
    direct: async () => {},
    ...app === "telegram" && { startLink: (token: string) => `https://t.me/FocalBot?start=${token}` },
  };
  const readBeliefs = vi.fn(async (window: ChatWindow) => beliefs(window));
  const loop = createChatLoop({
    transport, storage, members, identities, wallets,
    executor: new PaperExecutor(db, { perps: (now) => catalog.forTime(now).perps }),
    catalog, readBeliefs, readMarkets: async () => [], logger, random: () => 0, receipts, social, execution,
    publicUrl: "https://focal.example", setupUrl: "https://focal.example/setup", ...options.deps,
  });
  let event = 0;
  const handle = app === "telegram" ? "7" : sam;
  const dm = dmGroupId(app, app === "telegram" ? "7" : sam);
  const settle = async <T>(received: Promise<T>) => {
    await vi.advanceTimersByTimeAsync(5_000);
    return received;
  };
  /** A message in `sam`'s DM, or with `groupId`, a group's. */
  const message = async (text: string, extra: Partial<InboundMessage> = {}) => {
    const id = extra.messageId ?? String(++event);
    const inGroup = extra.groupId !== undefined && !isDmGroup(extra.groupId);
    await settle(loop.receive({
      kind: "message", eventId: `event-${id}`, groupId: dm, messageId: id, handle, fallbackName: handleFallback(handle),
      text, media: [], original: true, at: Date.now(), directed: !inGroup, directedText: text,
      ...!inGroup && { chatKind: "dm" as const }, ...extra,
    }));
    return id;
  };
  const react = async (messageId: string, extra: Partial<InboundReaction> = {}) => {
    await settle(loop.receive({
      kind: "reaction", eventId: `event-r-${++event}`, groupId: dm, messageId, handle, fallbackName: handleFallback(handle),
      emoji: "👍", added: true, at: Date.now(), chatKind: "dm", ...extra,
    }));
  };
  const fund = (who = sam) => {
    wallets.saveMember({ handle: who, privyUserId: `p${who}`, walletId: `w${who}`, address: "addr" }, start);
    wallets.setSigner(who, "active", start);
    wallets.setDisplayName(who, "sam", start);
  };
  let seen = 0;
  /** What focal posted since the last look, as [chat, text]. */
  const fresh = () => {
    const lines = posted.slice(seen).map(({ groupId, text }) => [groupId, text] as const);
    seen = posted.length;
    return lines;
  };
  const card = (groupId = dm) => db.prepare(
    "SELECT id, messageId FROM offers WHERE groupId = ? AND instr(id, ':') = 0 ORDER BY rowid DESC LIMIT 1",
  ).get(groupId) as { id: string; messageId: string } | undefined;
  const confirmations = () => db.prepare("SELECT handle, ref, amount_micros FROM money_confirmations ORDER BY id").all();
  const state = (groupId: string) => readGroupState({
    db, groupId, members, catalog: catalog.forTime(Date.now()), now: Date.now(), execution, social, receipts, identities,
  });
  return {
    db, storage, wallets, identities, social, receipts, members, catalog, execution, logger, readBeliefs, posted, loop, dm,
    message, react, fund, fresh, card, confirmations, state,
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

describe("a DM's words", () => {
  it.each([
    ["invest 50", { kind: "amount", amountMicros: 50_000_000n }],
    ["invest $50", { kind: "amount", amountMicros: 50_000_000n }],
    ["Buy 50", { kind: "amount", amountMicros: 50_000_000n }],
    ["buy $7.50", { kind: "amount", amountMicros: 7_500_000n }],
    ["put 50", { kind: "amount", amountMicros: 50_000_000n }],
    ["back 50", { kind: "amount", amountMicros: 50_000_000n }],
    ["call 20", { kind: "amount", amountMicros: 20_000_000n }],
    ["invest", { kind: "plain" }],
    ["buy", { kind: "plain" }],
    ["invest 25000", { kind: "too_big" }],
  ])("%j backs the card", (text, call) => {
    expect(parseInvest(text)).toEqual(call);
  });

  it.each(["buy sol", "invest in sol", "i'd buy that", "invest 0", "invest -5", "invest\n50", "buy 50 now"])("%j doesn't", (text) => {
    expect(parseInvest(text)).toBeUndefined();
  });

  it("leaves a group's call words as they were: \"buy 50\" there is chat", () => {
    expect(parseCall("buy 50")).toBeUndefined();
    expect(parseCall("invest 50")).toBeUndefined();
  });

  it.each([
    ["portfolio", "portfolio"], ["bags", "portfolio"], ["Positions", "portfolio"], ["balance", "balance"],
    ["dashboard", "dashboard"], ["setup", "setup"], ["access", "access"], ["help", "help"], ["/help", "help"],
    ["/start", "help"], ["board", "group_only"], ["all talk", "group_only"], ["rivalries", "group_only"],
    ["tabs", "group_only"], ["split", "group_only"],
  ])("reads %j as %s", (text, command) => {
    expect(parseDmCommand(text)).toBe(command);
  });

  it("names a DM's scope by its app and sends to its target", () => {
    expect(dmGroupId("telegram", "7")).toBe("dm:telegram:7");
    expect(chatTarget("dm:telegram:7")).toBe("7");
    expect(chatTarget("dm:imessage:cht_abc")).toBe("cht_abc");
    expect(chatTarget("-123")).toBe("-123");
    expect(isDmGroup("dm:imessage:+14155550001")).toBe(true);
    expect(isDmGroup("chat123")).toBe(false);
  });
});

describe("investing in a DM", () => {
  it("prices a take at once, then backs it with \"invest 50\", shows the portfolio and folds it", async () => {
    h = harness();
    h.fund();
    const take = await h.message(quote);
    // No lull and no reader window: the card is the answer, a reply to the take, with no dare before it.
    const [[chat, text]] = h.fresh() as [[string, string]];
    expect(chat).toBe(samDm);
    expect(text).toMatch(/^lol jensen's cooking again/);
    expect(text).toContain("min $5.16");
    expect(text).toMatch(/\ninvest 20 · drop event$/);
    expect(h.posted.at(-1)?.replyTo).toBe(take);
    expect(h.readBeliefs).toHaveBeenCalledTimes(1);
    expect(h.readBeliefs.mock.calls[0]![0].groupId).toBe(samDm);
    // Stamped as a receipt, in the DM's own scope.
    expect(h.receipts.byGroup(samDm, 10)).toHaveLength(1);

    await h.message("invest 50");
    const offer = h.card()!;
    expect(h.confirmations()).toEqual([{ handle: sam, ref: offer.id, amount_micros: 50_000_000 }]);
    const [[, bought]] = h.fresh() as [[string, string]];
    expect(bought).toMatch(/^filled\. long nvda \$[\d.]+, yes on nvda hits \$176 by dec 31 \$[\d.]+\./);
    expect(bought.endsWith(paper)).toBe(true);

    await h.message("portfolio");
    expect(h.fresh()).toEqual([
      [samDm, expect.stringMatching(/^you\. 1 open, 0 closed\. \$\d+\.\d\d in, /)],
      [samDm, "https://focal.example/dashboard"],
    ]);

    await h.message("close");
    expect(h.fresh()).toEqual([[samDm, expect.stringMatching(/^closed nvda\. you're (?:up|down|flat|even)/)]]);
    await h.message("bags");
    expect(h.fresh()[0]![1]).toMatch(/^you\. 0 open, 1 closed\./);
  });

  it("asks how much on a 👍 or a bare \"invest\", and takes a bare amount as the answer", async () => {
    h = harness();
    h.fund();
    await h.message(quote);
    const offer = h.card()!;
    h.fresh();
    await h.react(offer.messageId);
    expect(h.fresh()).toEqual([[samDm, `how much? say invest 20. min $5.16.\n${paper}`]]);
    expect(h.confirmations()).toEqual([]);
    await h.message("invest");
    expect(h.fresh()).toEqual([[samDm, `how much? say invest 20. min $5.16.\n${paper}`]]);
    await h.message("50");
    expect(h.confirmations()).toEqual([{ handle: sam, ref: offer.id, amount_micros: 50_000_000 }]);
    expect(h.fresh()[0]![1]).toMatch(/^filled\. /);
    // One basket per card, as in a group.
    await h.message("buy 20");
    expect(h.fresh()).toEqual([[samDm, `you're already in.\n${paper}`]]);
    expect(h.confirmations()).toHaveLength(1);
  });

  it("holds the group's guards: the minimum, the typo guard and nothing to invest in", async () => {
    h = harness();
    h.fund();
    await h.message("invest 50");
    expect(h.fresh()).toEqual([[samDm, dmLines.noCardYet]]);
    await h.message(quote);
    h.fresh();
    await h.message("invest 3");
    expect(h.fresh()).toEqual([[samDm, `$3 is under the minimum for this one. invest 6 or more.\n${paper}`]]);
    await h.message("invest 25000");
    expect(h.fresh()).toEqual([[samDm, `say it again with the amount.\n${paper}`]]);
    expect(h.confirmations()).toEqual([]);
  });

  it("never buys on a take alone", async () => {
    h = harness();
    h.fund();
    await h.message(quote);
    await h.message("solana rips this week");
    expect(h.confirmations()).toEqual([]);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM paper_executions").get()).toEqual({ n: 0 });
  });

  it("sends a member with no wallet to setup after the card, and again on their call, privately", async () => {
    h = harness();
    await h.message(quote);
    expect(h.fresh().map(([, text]) => text)).toEqual([
      expect.stringMatching(/\ninvest 20 · drop event$/), dmLines.nudge, "https://focal.example/setup",
    ]);
    await h.message("invest 50");
    expect(h.fresh().map(([, text]) => text)).toEqual([`one link, once. then it's all in here.\n${paper}`, "https://focal.example/setup"]);
    expect(h.confirmations()).toEqual([]);
  });

  it("nudges an unfunded DM member on message 3 and gates further messages behind setup", async () => {
    h = harness();
    await h.message("nvda price");
    expect(h.fresh().map(([, text]) => text)).toEqual([expect.stringMatching(/^nvda's at \$/)]);
    await h.message("sol price");
    expect(h.fresh().map(([, text]) => text)).toEqual([expect.stringMatching(/^sol's at \$/)]);
    await h.message("what stocks can i trade?");
    expect(h.fresh().map(([, text]) => text)).toEqual([
      expect.stringContaining("stocks, etfs, commodities & crypto"),
      dmLines.chatNudge,
      "https://focal.example/setup",
    ]);
    // 4th message is hard-gated behind setup until the wallet is activated (no LLM or market lookups burned).
    await h.message("btc price");
    expect(h.fresh().map(([, text]) => text)).toEqual([
      dmLines.setupGate,
      "https://focal.example/setup",
    ]);
    // Once set up, full access unlocks immediately.
    h.fund();
    await h.message("btc price");
    expect(h.fresh().map(([, text]) => text)).toEqual([expect.stringMatching(/^btc's at \$/)]);
  });

  it("puts a Telegram user's tokened setup link right in their own DM", async () => {
    h = harness({ app: "telegram" });
    await h.message(quote);
    const lines = h.fresh();
    expect(lines.every(([chat]) => chat === "dm:telegram:7")).toBe(true);
    const link = lines.at(-1)![1];
    expect(link).toMatch(/^https:\/\/focal\.example\/setup\?t=[\w-]{22}$/);
    expect(h.identities.describe(link.split("?t=")[1]!, Date.now())).toEqual({ app: "telegram", handle: "7" });
  });

  it("answers the account's own words", async () => {
    let balance = 0n;
    h = harness({ deps: { balance: async () => balance } });
    await h.message("balance");
    expect(h.fresh().map(([, text]) => text)).toEqual(["one link, once. then it's all in here.", "https://focal.example/setup"]);
    h.fund();
    await h.message("balance");
    expect(h.fresh().map(([, text]) => text)).toEqual([`$0 in your wallet. ${dmLines.addFunds}`, "https://focal.example/setup?fund=25"]);
    balance = 42_100_000n;
    await h.message("balance");
    expect(h.fresh().map(([, text]) => text)).toEqual(["$42.10 in your wallet."]);
    await h.message("setup");
    expect(h.fresh().map(([, text]) => text)).toEqual([dmLines.setUp, "https://focal.example/dashboard"]);
    await h.message("dashboard");
    expect(h.fresh().map(([, text]) => text)).toEqual(["everything you've called, live:\nhttps://focal.example/dashboard"]);
    await h.message("access");
    expect(h.fresh().map(([, text]) => text)).toEqual([dmLines.access, "https://focal.example/access"]);
    await h.message("help");
    expect(h.fresh().map(([, text]) => text)).toEqual([dmLines.help]);
    expect(dmLines.help.split("\n")).toHaveLength(3);
    await h.message("hey");
    expect(h.fresh().map(([, text]) => text)).toEqual([dmLines.noTake]);
  });

  it("answers a redelivered message once", async () => {
    h = harness();
    h.fund();
    await h.message(quote, { messageId: "same" });
    await h.message(quote, { messageId: "same" });
    expect(h.fresh()).toHaveLength(1);
    await h.message("invest 50", { messageId: "call" });
    await h.message("invest 50", { messageId: "call" });
    expect(h.fresh()).toHaveLength(1);
    expect(h.confirmations()).toHaveLength(1);
  });

  it("gives a DM its own cap: more cards than a group's three, and none of them count against the group", async () => {
    h = harness();
    h.fund();
    const dmTakes = ["solana rips this week", "tesla to the moon", "btc runs", "apple's back"];
    for (const take of dmTakes) await h.message(take);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM offers WHERE groupId = ?").get(samDm)).toEqual({ n: dmTakes.length });
    // In the group the same member still gets their card.
    await h.message(quote, { groupId: group, directed: false, messageId: "g-1" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.card(group)).toBeDefined();
    // A repeat is a repeat across both: the member has one wallet.
    h.fresh();
    await h.message("solana rips this week", { messageId: "again" });
    expect(h.fresh()).toEqual([[samDm, "already priced that one."]]);
  });

  it("caps a DM at its own daily cap", () => {
    const now = start;
    const offer = (groupId: string, at = now) => ({ keys: [], offeredAt: at, status: "open" as const, groupId });
    const inWindow = (history: { offeredAt: number }[]) => history.filter((past) => past.offeredAt > now - day).length;
    const dms = Array.from({ length: dmConfig.dailyCap - 1 }, () => offer(samDm));
    const groups = [offer(group), offer(group), offer(group)];
    expect(inWindow(cappedHistory([...dms, ...groups], true, now))).toBe(0);
    expect(inWindow(cappedHistory([...dms, ...groups], false, now))).toBe(3);
    expect(inWindow(cappedHistory([...dms, offer(samDm), ...groups], true, now))).toBe(dmConfig.dailyCap);
    // An open offer moved out of the window is still active, so it's still a repeat.
    expect(cappedHistory([offer(group)], true, now)).toEqual([{ keys: [], offeredAt: now - day - 60_000, status: "called" }]);
  });
});

describe("a DM's privacy", () => {
  it("keeps a DM's takes and positions off every group board, and on the member's own", async () => {
    h = harness();
    h.fund();
    h.members.see(group, sam, "sam", Date.now());
    await h.message(quote);
    await h.message("invest 50");
    const board = h.state(group);
    expect(board.trades).toEqual([]);
    expect(board.receipts).toEqual([]);
    expect(board.allTalk).toEqual([]);
    expect(board.rivalries).toEqual([]);
    // Never logged for the social game: no all talk, roast or frozen call can ever have it.
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM belief_snapshots").get()).toEqual({ n: 0 });
    const mine = h.state(samDm);
    expect(mine.trades).toEqual([expect.objectContaining({ handle: sam, groupId: samDm })]);
  });

  it("refuses a group's boards, fades and tabs in a line", async () => {
    h = harness();
    h.fund();
    await h.message(quote);
    h.fresh();
    for (const text of ["board", "all talk", "rivalries", "recap", "fade 20", "split 40 with maya", "tabs", "pay maya"]) {
      await h.message(text);
      expect(h.fresh(), text).toEqual([[samDm, dmLines.groupOnly]]);
    }
    expect(h.confirmations()).toEqual([]);
  });

  it("allows proactive position updates in a DM while blocking group roasts and verdicts", async () => {
    h = harness();
    const updated = h.loop.update(samDm, "1", "nvda's up 10%");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await updated).toBe(true);
    expect(await h.loop.announce(samDm, "roast")).toBeUndefined();
    await expect(h.loop.deliver(samDm, "verdict")).rejects.toEqual(new ChatSendError(false));
    expect(h.fresh()).toEqual([[samDm, "nvda's up 10%"]]);
  });

  it("drops an event whose kind and scope disagree", async () => {
    h = harness();
    await h.message(quote, { groupId: group, chatKind: "dm" });
    await h.message(quote, { groupId: samDm, chatKind: undefined, directed: false });
    expect(h.posted).toEqual([]);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 0 });
    expect(h.logger.warn).toHaveBeenCalledWith("chat kind and scope disagree", expect.anything());
  });

  it("has no public board and keeps private DM receipts off public receipt routes", async () => {
    h = harness();
    await h.message(quote);
    const source = {
      db: h.db, members: h.members, catalog: h.catalog, execution: h.execution, social: h.social, receipts: h.receipts,
      identities: h.identities,
    };
    expect(buildBoard(source, samDm)).toBeUndefined();
    const [receipt] = h.receipts.byGroup(samDm, 1);
    expect(receipt).toBeDefined();
    expect(await buildReceipt(source, receipt!.beliefId)).toBeUndefined();
  });
});

describe("the portfolio builder", () => {
  it("prices a DM's take with the builder it's given, on the DM's history", async () => {
    const built: Parameters<PortfolioBuilder>[0][] = [];
    let builder: PortfolioBuilder | undefined;
    const portfolioBuilder: PortfolioBuilder = async (request) => {
      built.push(request);
      return builder!(request);
    };
    h = harness({ deps: { portfolioBuilder } });
    builder = beliefPortfolio({ catalog: h.catalog, readMarkets: async () => [], readBeliefs: h.readBeliefs });
    h.fund();
    const take = await h.message(quote);
    expect(built).toEqual([expect.objectContaining({ messageId: take, memberId: sam, window: expect.objectContaining({ groupId: samDm }) })]);
    expect(built[0]!.window.messages.at(-1)).toMatchObject({ messageId: take, text: quote });
    expect(h.card()).toBeDefined();
    expect(built[0]!.history(sam)).toEqual([expect.objectContaining({ status: "called" })]);
  });

  it("fails closed on beliefs or an offer from outside the take", async () => {
    h = harness({
      deps: {
        portfolioBuilder: async ({ window }) => {
          const [belief] = beliefs({ ...window, groupId: group });
          return { beliefs: [belief!], decide: () => ({ offer: null, reason: null }) };
        },
      },
    });
    await h.message(quote);
    expect(h.fresh()).toEqual([[samDm, dmLines.noTake]]);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM beliefs").get()).toEqual({ n: 0 });
  });

  it("answers a failed build in a line and redacts DM handles from logs", async () => {
    h = harness({ deps: { portfolioBuilder: async () => { throw new Error("model down"); } } });
    await h.message(quote);
    expect(h.fresh()).toEqual([[samDm, "couldn't read that. try again."]]);
    expect(h.logger.warn).toHaveBeenCalledWith("portfolio build failed", { groupId: expect.stringMatching(/^dm:imessage:[0-9a-f]{10}$/) });
  });

  it("lets a DM member explore a different portfolio (\"short big tech\") after an uncalled overlapping one, while still blocking exact repeats", async () => {
    const catalog = recordedCatalog();
    h = harness({
      deps: {
        portfolioBuilder: dmPortfolioBuilder({
          catalog,
          readBeliefs: async () => [],
          readMarkets: async () => [],
          portfolioClient: null,
        }),
      },
    });
    h.fund();
    await h.message("build me a 4-asset AI and gold portfolio without tsla");
    const [[, firstCard]] = h.fresh() as [[string, string]];
    expect(firstCard).toContain("left out: TSLA (excluded)");

    // "short big tech" overlaps on MSFT/NVDA with the uncalled AI & gold card, so it must still build.
    await h.message("short big tech");
    const [[, secondCard]] = h.fresh() as [[string, string]];
    expect(secondCard).toContain("short");
    expect(secondCard).not.toBe("already priced that one.");

    // Repeating the exact same active portfolio still returns "already priced that one."
    await h.message("short big tech");
    expect(h.fresh()).toEqual([[samDm, "already priced that one."]]);
  });
});

describe("receipts", () => {
  it("shows a thesis stamped once per holding as one line, with its newest receipt's link", () => {
    const receipt = (hash: string, quote: string) => ({ memberId: "+1", quote, commitmentHash: hash.padEnd(64, "0"), status: "stamped" });
    const text = receiptsLine(
      [receipt("aaaa", "gold rips"), receipt("bbbb", "ai power"), receipt("cccc", "ai power"), receipt("dddd", "ai power")],
      () => "kav", "https://focal.test",
    );
    expect(text).toBe([
      "receipts",
      'kav: "gold rips" on chain. https://focal.test/r/aaaa00000000',
      'kav: "ai power" on chain. https://focal.test/r/bbbb00000000',
    ].join("\n"));
  });
});
