import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentStore } from "../../src/agents/index.ts";
import type { Belief } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import type { DmChatInput, DmChatResponder } from "../../src/bot/dm-chat.ts";
import { sanitizeDmReply } from "../../src/bot/dm-chat.ts";
import { displayTicker } from "../../src/bot/lookup.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { dmGroupId } from "../../src/bot/transport.ts";
import type { ChatTransport, InboundMessage } from "../../src/bot/transport.ts";
import { dmLines } from "../../src/bot/voice.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const sam = "+14155550001";
const dm = dmGroupId("imessage", sam);

function harness(dmChat: DmChatResponder) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const identities = new ChatIdentities(db);
  const members = new ChatMembers(db, wallets, identities);
  const agents = new AgentStore(db);
  const catalog = recordedCatalog();
  const sent: string[] = [];
  let seq = 0;
  const transport: ChatTransport = {
    app: "imessage",
    cardFormat: "text",
    limits: { messages: 60, windowMs: 60_000, typingRefreshMs: 60_000 },
    send: async (_groupId, text) => {
      sent.push(text);
      return `bot-${++seq}`;
    },
    react: async () => {},
    typing: async () => {},
    direct: async () => {},
  };
  const readBeliefs = vi.fn(async (window): Promise<Belief[]> => {
    const last = window.messages.at(-1);
    if (!last || !/nvidia|nvda/i.test(last.text)) return [];
    return [{
      kind: "price",
      id: `b-${last.messageId}`,
      groupId: window.groupId,
      memberId: last.memberId,
      messageIds: [last.messageId],
      quote: last.text,
      subject: "NVIDIA",
      ticker: "NVDA",
      assetClass: "equity",
      direction: "up",
      horizon: "weeks",
      confidence: "high",
      tell: null,
      at: last.at,
    }];
  });
  const loop = createChatLoop({
    transport,
    storage,
    members,
    identities,
    wallets,
    executor: new PaperExecutor(db, { perps: (now) => catalog.forTime(now).perps }),
    catalog,
    readBeliefs,
    readMarkets: async () => [],
    dmChat,
    agents,
    setupUrl: "https://focal.example/setup",
    logger: { warn: vi.fn(), info: vi.fn() },
    instant: true,
  });

  async function say(text: string) {
    const id = `m-${++seq}`;
    const event: InboundMessage = {
      kind: "message",
      eventId: `evt-${id}`,
      groupId: dm,
      messageId: id,
      handle: sam,
      fallbackName: "sam",
      text,
      media: [],
      original: true,
      at: Date.now(),
      directed: true,
      directedText: text,
      chatKind: "dm",
    };
    await loop.receive(event);
    await loop.flush();
  }

  const fund = () => {
    wallets.saveMember({ handle: sam, privyUserId: "did:privy:sam", walletId: "w-sam", address: "addr-sam" }, Date.now());
    wallets.setSigner(sam, "active", Date.now());
  };

  return { db, storage, sent, agents, readBeliefs, fund, say, stop: async () => { await loop.stop(); db.close(); } };
}

describe("sanitizeDmReply", () => {
  it("cleans markdown, URLs, curly apostrophes, and exclamations while blocking domains, addresses, HTML, advice, and fake fills", () => {
    expect(sanitizeDmReply("Hey! Check [Reuters](https://reuters.com/x) **today**.")).toBe("hey. check reuters today.");
    expect(sanitizeDmReply("anthropic launched a new model. ([reuters.com](https://reuters.com/x), [bloomberg.com](https://bloomberg.com/y))")).toBe("anthropic launched a new model.");
    expect(sanitizeDmReply("anthropic launched a new model [reuters.com](https://reuters.com/x).")).toBe("anthropic launched a new model.");
    expect(sanitizeDmReply("anthropic and openai found encryption weaknesses. ([apnews.com](https://apnews.com/article/bd8ee8d5cfe695f147b2acd85f62b592?utm_source=openai))")).toBe("anthropic and openai found encryption weaknesses.");
    expect(sanitizeDmReply("that’s clean")).toBe("that's clean");
    expect(sanitizeDmReply("you should buy nvda right now")).toBeNull();
    expect(sanitizeDmReply("analysts set a price target of $200")).toBeNull();
    expect(sanitizeDmReply("claim your airdrop at evil.example/claim")).toBeNull();
    expect(sanitizeDmReply("join t.me/evilbot for alpha")).toBeNull();
    expect(sanitizeDmReply("visit www.evil.com/x")).toBeNull();
    expect(sanitizeDmReply("open tg://resolve?domain=evilbot")).toBeNull();
    expect(sanitizeDmReply("check bit.ly/3abc")).toBeNull();
    expect(sanitizeDmReply("send usdc to 9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM")).toBeNull();
    expect(sanitizeDmReply("<script>alert(1)</script>")).toBeNull();
    expect(sanitizeDmReply("i'd go long sol, load up before friday")).toBeNull();
    expect(sanitizeDmReply("sol is the best buy right now")).toBeNull();
    expect(sanitizeDmReply("i recommend buying nvda")).toBeNull();
    expect(sanitizeDmReply("buy sol now")).toBeNull();
    expect(sanitizeDmReply("done. i bought $500 of nvda")).toBeNull();
    expect(sanitizeDmReply("i invested $500 for you")).toBeNull();
    expect(sanitizeDmReply("nvda will go up 20%")).toBeNull();
  });

  it("strips crypto wrapper suffixes for clean user-facing tickers", () => {
    expect(displayTicker("QQQx")).toBe("QQQ");
    expect(displayTicker("MSFTx")).toBe("MSFT");
    expect(displayTicker("NVDAx")).toBe("NVDA");
    expect(displayTicker("GLDon")).toBe("GLD");
    expect(displayTicker("SLVon")).toBe("SLV");
    expect(displayTicker("XAUt0")).toBe("GOLD");
    expect(displayTicker("kBONK")).toBe("BONK");
    expect(displayTicker("COPX")).toBe("COPX");
  });
});

describe("conversational DM router (dmChat)", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const stop of cleanups.splice(0)) await stop();
  });

  it("answers greetings naturally, preserves multi-turn history, routes takes & agents, and nudges setup at 3 messages", async () => {
    const calls: DmChatInput[] = [];
    const dmChat = vi.fn<DmChatResponder>(async (input) => {
      calls.push(input);
      if (input.message === "hey") {
        return { action: "reply", reply: "hey — what's on your mind? ask about any market or drop a take." };
      }
      if (input.message === "help me setup") {
        return { action: "command", command: "setup" };
      }
      if (input.message === "yeah i think it rips this month") {
        return { action: "price_take", scope: "single", thesis: "nvda rips this month" };
      }
      if (input.message === "keep an eye on nvda for me") {
        return { action: "create_agent", agentAsk: "make focal my nvda analyst" };
      }
      return { action: "reply", reply: "nvda reports next month." };
    });
    const h = harness(dmChat);
    cleanups.push(h.stop);

    await h.say("hey");
    expect(h.sent).toEqual(["hey — what's on your mind? ask about any market or drop a take."]);

    // Pure quote shortcut stays instant (zero dmChat call) and still enters multi-turn history.
    await h.say("nvda price");
    expect(dmChat).toHaveBeenCalledTimes(1);
    expect(h.sent.at(-1)).toMatch(/^nvda's at \$/);

    // 3rd DM message hits dmChat with previous user + assistant turns and triggers the 3-message setup nudge.
    await h.say("when is earnings?");
    expect(dmChat).toHaveBeenCalledTimes(2);
    expect(calls[1]!.history.map((t) => t.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(h.sent.slice(-3)).toEqual([
      "nvda reports next month.",
      dmLines.chatNudge,
      "https://focal.example/setup",
    ]);

    // 4th message while still unfunded is hard-gated with ZERO LLM calls burned.
    await h.say("what about amd?");
    expect(dmChat).toHaveBeenCalledTimes(2);
    expect(h.sent.slice(-2)).toEqual([dmLines.setupGate, "https://focal.example/setup"]);

    // Once set up, follow-up pronoun take & agent routing unlock immediately.
    h.fund();
    await h.say("yeah i think it rips this month");
    expect(h.readBeliefs).toHaveBeenCalled();
    expect(h.sent.at(-1)).toContain("invest 20");

    // Follow-up question receives activeCard so the bot can see its own card's constituents and payoff.
    await h.say("what's in that?");
    expect(calls.at(-1)?.activeCard).toContain("min $");

    // Count-only edit ("make it 3 stocks") after an active card still routes through dmChat with activeCard context.
    await h.say("make it 3 stocks");
    expect(calls.at(-1)?.message).toBe("make it 3 stocks");
    expect(calls.at(-1)?.activeCard).toContain("min $");

    // Agent ask routes cleanly into AgentStore (including "watch nvda for me").
    await h.say("watch nvda for me");
    expect(h.agents.list(sam)).toHaveLength(1);
    expect(h.agents.list(sam)[0]!.name).toBe("NVDA Analyst");

    // Natural account asks ("help me setup") route cleanly to deterministic dmAnswer.
    await h.say("help me setup");
    expect(h.sent.at(-1)).toBe(dmLines.setUp);
  });

  it("keeps the free-tier gate persistent across 48h sweeps and blocks unfunded agent creation", async () => {
    const dmChat = vi.fn<DmChatResponder>(async () => ({ action: "reply", reply: "gold is steady today." }));
    const h = harness(dmChat);
    cleanups.push(h.stop);

    // Unfunded user cannot create persistent live agents.
    await h.say("watch nvda for me");
    expect(h.agents.list(sam)).toHaveLength(0);
    expect(h.sent.at(-1)).toBe("https://focal.example/setup");

    // Account commands ("help", "where is the dashboard", "how do i add money") never burn free slots.
    await h.say("help");
    await h.say("where is the dashboard");
    await h.say("how do i add money");
    expect(h.storage.dmFreeUsed(sam)).toBe(0);

    // Exhaust 3 free preview replies, then run a 48h+ sweep: the gate must NOT reset.
    await h.say("msg 1");
    await h.say("msg 2");
    await h.say("msg 3");
    h.storage.sweep(Date.now() + 72 * 3_600_000);
    await h.say("msg 4 after sweep");
    expect(dmChat).toHaveBeenCalledTimes(3);
    expect(h.sent.slice(-2)).toEqual([dmLines.setupGate, "https://focal.example/setup"]);

    // Account commands still work past the gate so the user isn't dead-ended.
    await h.say("how do i add money");
    expect(h.sent.at(-1)).toBe("https://focal.example/setup");
  });

  it("never sends deterministic stockLine refusals or account commands to dmChat", async () => {
    const dmChat = vi.fn<DmChatResponder>(async () => ({ action: "reply", reply: "should not be called" }));
    const h = harness(dmChat);
    cleanups.push(h.stop);

    await h.say("should i buy nvda?");
    expect(h.sent.at(-1)).toBe("i don't make picks. tell me what you believe and i'll price it.");
    await h.say("help");
    expect(dmChat).not.toHaveBeenCalled();
  });
});
