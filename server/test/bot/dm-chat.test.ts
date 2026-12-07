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

  return { sent, agents, readBeliefs, fund, say, stop: async () => { await loop.stop(); db.close(); } };
}

describe("sanitizeDmReply", () => {
  it("cleans markdown, URLs, and exclamations while blocking advice/targets", () => {
    expect(sanitizeDmReply("Hey! Check [Reuters](https://reuters.com/x) **today**.")).toBe("hey. check reuters today.");
    expect(sanitizeDmReply("you should buy nvda right now")).toBeNull();
    expect(sanitizeDmReply("analysts set a price target of $200")).toBeNull();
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

    // Agent ask routes cleanly into AgentStore.
    await h.say("keep an eye on nvda for me");
    expect(h.agents.list(sam)).toHaveLength(1);
    expect(h.agents.list(sam)[0]!.name).toBe("NVDA Analyst");

    // Natural account asks ("help me setup") route cleanly to deterministic dmAnswer.
    await h.say("help me setup");
    expect(h.sent.at(-1)).toBe(dmLines.setUp);
  });

  it("never sends deterministic stockLine refusals or account commands to dmChat", async () => {
    const dmChat = vi.fn<DmChatResponder>(async () => ({ action: "reply", reply: "should not be called" }));
    const h = harness(dmChat);
    cleanups.push(h.stop);

    await h.say("should i buy nvda?");
    expect(h.sent.at(-1)).toBe("i don't make picks. tell me what you believe and i'll build the solana side.");
    await h.say("help");
    expect(dmChat).not.toHaveBeenCalled();
  });
});
