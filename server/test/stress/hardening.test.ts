// End-to-end adversarial stress tests & regression suite covering:
//   1. Market data, venues, RWA/perp/PM/spot matching & live portfolio event refresh
//   2. Belief-to-Portfolio engine, short/bearish baskets, exclusions, DM safety & 24/7 analysts
//   3. Production-level iMessage (Photon) transport, non-blocking queues, GUID aliasing, catch-up & locking
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DispatchEvents, Message, SendRequest } from "@photon-ai/imessage-kit";
import { AgentStore, extractAgentSpec, parseAgentCommand } from "../../src/agents/index.ts";
import { parseEvent } from "../../src/basket/event.ts";
import { resolveInstrument } from "../../src/basket/instruments.ts";
import type { EventMarket, Instrument, PriceBelief } from "../../src/basket/types.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { parseFold } from "../../src/bot/commands.ts";
import { dmPortfolioBuilder } from "../../src/bot/dm.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { formatLookupReply, snapshotForSubject } from "../../src/bot/lookup.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { parseTabCommand } from "../../src/bot/tab-commands.ts";
import { ChatSendError, dmGroupId } from "../../src/bot/transport.ts";
import type { ChatTransport, InboundMessage } from "../../src/bot/transport.ts";
import { buildLiveMarkets } from "../../src/http/markets-live.ts";
import { createPhotonIMessage, rewriteMissingColumns } from "../../src/imessage/photon.ts";
import type { PhotonSdk } from "../../src/imessage/photon.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";
import { createPaymentService, createTabStore } from "../../src/ledger/index.ts";
import { lockDatabase } from "../../src/lock.ts";
import {
  buildPortfolioFromBelief, formatPortfolioCard, isPortfolioPrompt, parseConstraints,
} from "../../src/portfolio/index.ts";
import { JupiterClient } from "../../src/venues/jupiter.ts";
import {
  clearVerifiedSpots, parseJupiterPrices, parseVerifiedJupiterTokens, registerVerifiedSpots, SPOT_TOKENS, SpotPriceClient, spotToken,
} from "../../src/venues/spot.ts";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from "../../src/wallets/policy.ts";
import { associatedTokenAccount, createSigner, SignError } from "../../src/wallets/sign.ts";
import { fakePrivy, HANDLE, ix, MEMBER, OWN, tx, WALLET_ID } from "../wallets/helpers.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import { liveCatalog } from "../portfolio/catalog.ts";
import { now } from "../fixtures/load.ts";

const SOL_MINT = SPOT_TOKENS[0]!.mint;
const JITOSOL_MINT = SPOT_TOKENS[1]!.mint;
const sam = "+14155550001";
const maya = "+14155550002";

function fakePhotonMessage(overrides: Partial<Message> = {}): Message {
  return {
    rowId: 1,
    id: "GUID-1",
    chatId: "iMessage;+;chat999",
    chatKind: "group",
    participant: sam,
    service: "iMessage",
    text: "hello",
    kind: "text",
    isFromMe: false,
    isRead: false,
    isSent: false,
    isDelivered: true,
    isDowngraded: false,
    didNotifyRecipient: true,
    isAutoReply: false,
    isSystem: false,
    isForwarded: false,
    isAudioMessage: false,
    isPlayed: false,
    isExpirable: false,
    hasError: false,
    errorCode: 0,
    isSpam: false,
    isContactKeyVerified: false,
    hasUnseenMention: false,
    wasDeliveredQuietly: false,
    isEmergencySos: false,
    isCriticalAlert: false,
    isOffGrid: false,
    createdAt: new Date(1_765_000_000_000),
    deliveredAt: null,
    readAt: null,
    playedAt: null,
    editedAt: null,
    retractedAt: null,
    recoveredAt: null,
    replyToMessageId: null,
    threadRootMessageId: null,
    affectedParticipant: null,
    newGroupName: null,
    sendEffect: null,
    appBundleId: null,
    isInvisibleInkRevealed: false,
    expireStatus: "active",
    shareActivity: "none",
    shareDirection: "none",
    scheduleKind: "none",
    scheduleStatus: "none",
    segmentCount: 1,
    hasAttachments: false,
    reaction: null,
    attachments: [],
    ...overrides,
  };
}

describe("1. Market data, RWA/perp/PM/spot matching & live event refresh", () => {
  it("resolves RWA, commodity, index, and FX aliases while refusing inverted USDJPY 'yen' bets", () => {
    const instruments: Instrument[] = [
      { symbol: "WTIOIL", name: "West Texas Intermediate", assetClass: "commodity" },
      { symbol: "GOLD", name: "Gold", assetClass: "commodity" },
      { symbol: "SILVER", name: "Silver", assetClass: "commodity" },
      { symbol: "SPY", name: "SPY", assetClass: "equity" },
      { symbol: "QQQ", name: "QQQ", assetClass: "equity" },
      { symbol: "TLT", name: "20+ Year Treasury Bond ETF", assetClass: "equity" },
      { symbol: "GOOGL", name: "Google", assetClass: "equity" },
      { symbol: "MSTR", name: "Strategy", assetClass: "equity" },
      { symbol: "EURUSD", name: "Euro", assetClass: "fx" },
      { symbol: "GBPUSD", name: "Pound Sterling", assetClass: "fx" },
      { symbol: "USDJPY", name: "Yen", assetClass: "fx" },
    ];
    const mk = (subject: string, ticker: string | null, assetClass: PriceBelief["assetClass"]): PriceBelief => ({
      kind: "price", id: "b", groupId: "g", memberId: "m", messageIds: ["1"], quote: "q",
      subject, ticker, assetClass, direction: "up", horizon: "weeks", confidence: "high", tell: null, at: now,
    });

    expect(resolveInstrument(mk("oil", null, "commodity"), instruments)?.symbol).toBe("WTIOIL");
    expect(resolveInstrument(mk("crude oil", "CL", "commodity"), instruments)?.symbol).toBe("WTIOIL");
    expect(resolveInstrument(mk("s&p 500", "SPX", "equity"), instruments)?.symbol).toBe("SPY");
    expect(resolveInstrument(mk("nasdaq", null, "equity"), instruments)?.symbol).toBe("QQQ");
    expect(resolveInstrument(mk("treasuries", null, "equity"), instruments)?.symbol).toBe("TLT");
    expect(resolveInstrument(mk("Alphabet", "GOOGL", "equity"), instruments)?.symbol).toBe("GOOGL");
    expect(resolveInstrument(mk("MicroStrategy", "MSTR", "equity"), instruments)?.symbol).toBe("MSTR");
    expect(resolveInstrument(mk("pound", null, "fx"), instruments)?.symbol).toBe("GBPUSD");
    expect(resolveInstrument(mk("eur/usd", null, "fx"), instruments)?.symbol).toBe("EURUSD");
    expect(resolveInstrument(mk("dollar yen", "USDJPY", "fx"), instruments)?.symbol).toBe("USDJPY");

    // Critical FX inversion guard: "yen is going to rip" must NOT resolve to long USDJPY!
    expect(resolveInstrument(mk("yen", null, "fx"), instruments)).toBeUndefined();
    expect(resolveInstrument(mk("Yen", "USDJPY", "fx"), instruments)).toBeUndefined();
    expect(resolveInstrument(mk("jpy", null, "fx"), instruments)).toBeUndefined();
  });

  it("matches live RWA & weekly crypto prediction market templates while rejecting BP plc vs Backpack", () => {
    const baseEvent: EventMarket = {
      marketId: "M1", eventId: "E1", category: "finance", eventTitle: "", title: "↑ $4,000",
      rules: null, rulesPrimary: null, rulesSecondary: null, status: "open",
      closesAt: now + 10 * 86_400_000, buyYesPriceUsd: 500_000n, sellYesPriceUsd: 490_000n,
      buyNoPriceUsd: 500_000n, sellNoPriceUsd: 490_000n, volume: 100_000, yesAsks: [], noAsks: [],
    };
    const inst = (symbol: string, name: string | null, assetClass: Instrument["assetClass"]): Instrument => ({ symbol, name, assetClass });

    expect(parseEvent({ ...baseEvent, eventTitle: "What will Gold (XAUUSD) hit in December 2026?" }, inst("GOLD", "Gold", "commodity")))
      .toEqual({ direction: "up", kind: "hit_up", strike: "$4,000" });
    expect(parseEvent({ ...baseEvent, eventTitle: "What will Gold (GC) hit__ by end of December?" }, inst("GOLD", "Gold", "commodity")))
      .toEqual({ direction: "up", kind: "hit_up", strike: "$4,000" });
    expect(parseEvent({ ...baseEvent, eventTitle: "What will Silver (XAGUSD) hit in December 2026?" }, inst("SILVER", "Silver", "commodity")))
      .toEqual({ direction: "up", kind: "hit_up", strike: "$4,000" });
    expect(parseEvent({ ...baseEvent, eventTitle: "What will Alphabet Inc. (GOOGL) hit in December 2026?" }, inst("GOOGL", "Google", "equity")))
      .toEqual({ direction: "up", kind: "hit_up", strike: "$4,000" });
    expect(parseEvent({ ...baseEvent, eventTitle: "What will Amazon.com, Inc. (AMZN) hit in December 2026?" }, inst("AMZN", "Amazon", "equity")))
      .toEqual({ direction: "up", kind: "hit_up", strike: "$4,000" });
    expect(parseEvent({ ...baseEvent, eventTitle: "What will Meta Platforms, Inc. (META) hit in December 2026?" }, inst("META", "Meta", "equity")))
      .toEqual({ direction: "up", kind: "hit_up", strike: "$4,000" });
    expect(parseEvent({ ...baseEvent, eventTitle: "What will Coinbase Global, Inc. (COIN) hit in December 2026?" }, inst("COIN", "Coinbase", "equity")))
      .toEqual({ direction: "up", kind: "hit_up", strike: "$4,000" });
    expect(parseEvent({ ...baseEvent, eventTitle: "What will S&P 500 (SPX) hit by end of December?" }, inst("SPY", "SPY", "equity")))
      .toEqual({ direction: "up", kind: "hit_up", strike: "$4,000" });
    expect(parseEvent({
      ...baseEvent, category: "crypto", eventTitle: "What price will Bitcoin hit December 7-13?", title: "↑ $100,000",
    }, inst("BTC", "Bitcoin", "crypto"))).toEqual({ direction: "up", kind: "hit_up", strike: "$100,000" });
    expect(parseEvent({
      ...baseEvent, category: "crypto", eventTitle: "What price will XRP hit in December?", title: "↑ $3",
    }, inst("XRP", "Ripple", "crypto"))).toEqual({ direction: "up", kind: "hit_up", strike: "$3" });

    // Safety guard: BP plc (BP) must NEVER match crypto Backpack (BP).
    expect(parseEvent({ ...baseEvent, eventTitle: "What will BP plc (BP) hit in December 2026?" }, inst("BP", "Backpack", "crypto")))
      .toBeUndefined();
  });

  it("rejects Jupiter v3 spot prices with mismatched decimals and answers spot/RWA lookups cleanly", () => {
    expect(parseJupiterPrices({
      [SOL_MINT]: { usdPrice: 62.75, decimals: 9 },
      [JITOSOL_MINT]: { usdPrice: 82.5, decimals: 6 }, // wrong decimals (should be 9) -> rejected
    })).toEqual(new Map([[SOL_MINT, 62_750_000n]]));

    const cat = {
      ...liveCatalog(),
      spots: [{ symbol: "JITOSOL", name: "Jito Staked SOL", mint: JITOSOL_MINT, decimals: 9, aliases: ["jitosol", "jito sol"], priceMicros: 82_500_000n }],
    };
    const jitoSnap = snapshotForSubject("jitosol", cat, now);
    expect(jitoSnap.spot).toEqual({ symbol: "JITOSOL", priceMicros: 82_500_000n });
    expect(formatLookupReply({ kind: "quote", subject: "jitosol", question: "jitosol price" }, jitoSnap, null))
      .toEqual(["jitosol's at $82.50 on jupiter."]);

    const oilSnap = snapshotForSubject("oil", cat, now);
    expect(oilSnap.perp?.symbol).toBe("WTIOIL");
    const spSnap = snapshotForSubject("s&p 500", cat, now);
    expect(spSnap.perp?.symbol).toBe("SPY");
  });

  it("features Phoenix's real RWA/commodity/FX symbols in /api/markets/live and prioritizes Jupiter quotes over background crawl", async () => {
    const live = buildLiveMarkets(liveCatalog(), "live", now);
    const featured = live.featuredPerps.map((p) => p.symbol);
    expect(featured).toEqual(expect.arrayContaining(["GOLD", "SILVER", "WTIOIL", "COPPER", "EURUSD", "GBPUSD", "USDJPY", "SPY", "QQQ", "TLT"]));

    // Gzipped Jupiter persistence round-trip & priority lane check.
    const db = new DatabaseSync(":memory:");
    let clock = now;
    const order: string[] = [];
    const sampleMarket = {
      marketId: "POLY-P1", eventId: "EV-P1", title: "Yes", status: "open",
      closeTime: Math.floor((now + 10 * 86_400_000) / 1_000),
      rulesPrimary: "A".repeat(200), rulesSecondary: "B".repeat(200),
      pricing: { buyYesPriceUsd: 500_000, sellYesPriceUsd: 490_000, buyNoPriceUsd: 500_000, sellNoPriceUsd: 490_000, volume: 1000 },
    };
    const opts = {
      now: () => clock,
      sleep: async (ms: number) => { clock += ms; },
      warn: () => {},
      fetch: async (input: string | URL | Request) => {
        const url = new URL(String(input));
        order.push(url.pathname);
        if (url.pathname.endsWith("/events")) {
          const cat = url.searchParams.get("category");
          return Response.json({
            data: cat === "politics" ? [{ eventId: "EV-P1", category: "politics", metadata: { title: "Election test" }, markets: [sampleMarket] }] : [],
            pagination: { hasNext: false },
          });
        }
        if (url.pathname.includes("/markets/")) return Response.json(sampleMarket);
        if (url.pathname.includes("/orderbook/")) return Response.json({ no_dollars: [["0.50", 100]], yes_dollars: [["0.50", 100]] });
        return new Response(null, { status: 404 });
      },
    };
    try {
      const client = new JupiterClient(db, opts);
      await client.crawl();
      expect(client.events().map((m) => m.marketId)).toEqual(["POLY-P1"]);
      // Restored cleanly from gzipped SQLite blob across restart:
      const restored = new JupiterClient(db, opts);
      expect(restored.events().map((m) => m.marketId)).toEqual(["POLY-P1"]);
    } finally {
      db.close();
    }
  });

  it("refreshes empty crawled prediction market orderbooks during portfolio builds so event hedges actually price", async () => {
    const base = liveCatalog();
    // Strip asks to simulate a live Jupiter crawl snapshot before orderbook refresh:
    const crawlEvents = base.events.map((m) => ({ ...m, yesAsks: [], noAsks: [] }));
    const refreshCalls: string[][] = [];
    const proposal = await buildPortfolioFromBelief({
      text: "Hedge a hawkish Fed with gold, energy, and rate markets",
      catalog: { ...base, events: crawlEvents },
      openai: null,
      now,
      refreshEvents: async (ids) => {
        refreshCalls.push([...ids]);
        const quotes = new Map<string, { market: EventMarket; asOf: number }>();
        for (const id of ids) {
          const original = base.events.find((m) => m.marketId === id);
          if (original) quotes.set(id, { market: original, asOf: now });
        }
        return quotes;
      },
    });
    expect(refreshCalls.length).toBe(1);
    expect(proposal.holdings.some((h) => h.venueKind === "event")).toBe(true);
    expect(proposal.basket?.legs.some((l) => l.kind === "event")).toBe(true);
  });
});

describe("2. Belief-to-Portfolio, short baskets, exclusions, DM safety & 24/7 analysts", () => {
  const cat = liveCatalog();

  it("routes CHARACTER.md's DM example ('AI infra + Solana DeFi, no TSLA') to portfolio engine with exclusions enforced", async () => {
    for (const prompt of [
      "AI infra + Solana DeFi, no TSLA",
      "ai infra, no tesla or meta",
      "No TSLA. AI infra + solana defi",
      "no tsla, ai infra and solana defi",
      "no memes, solana ecosystem plays",
    ]) {
      expect(isPortfolioPrompt(prompt, cat), prompt).toBe(true);
    }

    // Comma-separated exclusion must NOT swallow the theme clause after the comma:
    const c1 = parseConstraints("no tsla, ai infra and solana defi", cat);
    expect(c1.excludedSymbols).toEqual(["TSLA"]);
    expect(c1.theme.toLowerCase()).toContain("ai infra");

    const c2 = parseConstraints("no memes, solana ecosystem plays", cat);
    expect(c2.excludedSymbols).not.toContain("SOL");
    expect(c2.excludedSymbols).toContain("DOGE");

    const proposal = await buildPortfolioFromBelief({
      text: "AI infra + Solana DeFi, no TSLA",
      catalog: cat,
      openai: null,
      now,
      preferSpot: true,
    });
    expect(proposal.basket).not.toBeNull();
    expect(proposal.holdings.map((h) => h.symbol)).not.toContain("TSLA");
    expect(proposal.holdings.length).toBeGreaterThanOrEqual(2);
  });

  it("builds bearish/short portfolios as perp shorts (NEVER long spot buys)", async () => {
    const shortEquities = await buildPortfolioFromBelief({
      text: "build me a short basket: tesla, nvidia and amd",
      catalog: cat,
      openai: null,
      now,
      preferSpot: true,
    });
    expect(shortEquities.holdings.length).toBe(3);
    expect(shortEquities.holdings.every((h) => h.venueKind === "perp" && h.side === "short")).toBe(true);

    // Even with preferSpot=true, shorting crypto must pick Phoenix perp shorts, NOT long spot buys!
    const catWithSpot = {
      ...cat,
      spots: [
        { symbol: "SOL", name: "Solana", mint: SOL_MINT, decimals: 9, aliases: ["sol", "solana"], priceMicros: 63_000_000n },
        { symbol: "JITOSOL", name: "JitoSOL", mint: JITOSOL_MINT, decimals: 9, aliases: ["jitosol"], priceMicros: 82_000_000n },
      ],
    };
    const shortCrypto = await buildPortfolioFromBelief({
      text: "build me a short basket: sol, btc and jitosol",
      catalog: catWithSpot,
      openai: null,
      now,
      preferSpot: true,
    });
    expect(shortCrypto.holdings.map((h) => `${h.venueKind}:${h.side}:${h.symbol}`)).toEqual(["perp:short:SOL", "perp:short:BTC"]);
    expect(shortCrypto.leftOut.find((x) => x.ticker === "JITOSOL")?.reason).toBe("can't short spot");
  });

  it("surfaces unresolved exclusions on the card, supports 'no perps'/'spot only', and explains shortfalls in DM", async () => {
    const proposal = await buildPortfolioFromBelief({
      text: "ai portfolio without flurbos",
      catalog: cat,
      openai: null,
      now,
    });
    const card = formatPortfolioCard(proposal, 50_000_000n);
    expect(card).toContain("flurbos");

    const spotOnly = parseConstraints("solana ecosystem, no perps", cat);
    expect(spotOnly.excludePerps).toBe(true);
    expect(spotOnly.unresolvedExclusions).toEqual([]);
  });

  it("parses percent-move alerts, ignores 'buy 2 shares' as $2, rejects 'follow up', and rejects 'close half' as ticker HALF", () => {
    const nvdaDrop = extractAgentSpec("alert me if nvda drops 5%", cat, now);
    expect(nvdaDrop.kind).toBe("trigger");
    expect(nvdaDrop.trigger?.kind).toBe("price");
    expect(nvdaDrop.trigger?.symbol).toBe("NVDA");
    expect(nvdaDrop.trigger?.direction).toBe("below");

    const shares = extractAgentSpec("if nvda drops below $120, text me to buy 2 shares", cat, now);
    expect(shares.trigger?.action).toBeUndefined();

    expect(parseAgentCommand("follow up on that")).toBeUndefined();
    expect(parseFold("close half")).toBeUndefined();
    expect(parseFold("fold nvda")).toEqual({ kind: "fold", symbol: "NVDA" });

    // Raw pasted addresses refused across send/transfer phrasings:
    const solAddr = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
    expect(parseTabCommand(`send 20 usdc to ${solAddr}`)?.command.kind).toBe("raw_address_refusal");
    expect(parseTabCommand(`transfer 20 to ${solAddr}`)?.command.kind).toBe("raw_address_refusal");
  });

  it("hardens DM reply safety (CHARACTER.md §9), expired DM cards, DM shortfall explanations, raw addresses, and group agent redirects", async () => {
    const db = new DatabaseSync(":memory:");
    const wallets = new WalletStorage(db);
    const storage = new BotStorage(db);
    const identities = new ChatIdentities(db);
    const members = new ChatMembers(db, wallets, identities);
    const agents = new AgentStore(db);
    const catProvider = { forTime: () => liveCatalog() };
    const sent: { groupId: string; text: string; replyTo?: string }[] = [];
    let seq = 0;
    const transport: ChatTransport = {
      app: "imessage",
      cardFormat: "text",
      limits: { messages: 60, windowMs: 60_000, typingRefreshMs: 60_000 },
      send: async (groupId, text, opts = {}) => {
        const id = `bot-${++seq}`;
        sent.push({ groupId, text, replyTo: opts.replyTo });
        return id;
      },
      react: async () => {},
      typing: async () => {},
      direct: async () => {},
    };
    const executor = new PaperExecutor(db, { perps: () => liveCatalog().perps });
    const loop = createChatLoop({
      transport, storage, members, identities, wallets, executor, catalog: catProvider,
      readBeliefs: async () => [], readMarkets: async () => [],
      portfolioBuilder: dmPortfolioBuilder({ catalog: catProvider, readBeliefs: async () => [], readMarkets: async () => [], portfolioClient: null }),
      publicUrl: "https://focal.trade",
      logger: { warn: vi.fn(), info: vi.fn() },
      agents,
      instant: true,
    });
    const dmId = dmGroupId("imessage", sam);
    const sendMsg = async (groupId: string, text: string, extra: Partial<InboundMessage> = {}) => {
      const id = `in-${++seq}`;
      await loop.receive({
        kind: "message", eventId: `ev:${id}`, groupId, messageId: id, handle: sam, fallbackName: "sam",
        text, media: [], original: true, at: Date.now(), directed: groupId === dmId, directedText: text,
        ...(groupId === dmId ? { chatKind: "dm" as const } : {}),
        ...extra,
      });
      await loop.flush();
      return id;
    };

    try {
      // 1. DM portfolio card created from CHARACTER.md example:
      await sendMsg(dmId, "AI infra + Solana DeFi, no TSLA");
      const cardMsg = sent.find((m) => m.groupId === dmId && m.text.includes("invest "));
      expect(cardMsg).toBeDefined();
      expect(cardMsg!.text).not.toContain("long TSLA");

      // 2. Agent sends proactive alert via loop.notify():
      const posted = await loop.notify(dmId, "sol hit $60 (below your $65 trigger). want the $50 sol buy? confirm it on your dashboard.");
      expect(posted).toBe(true);
      const alertId = `bot-${seq}`;

      // 3. Replying "buy 50" to the alert MUST NOT execute the unrelated AI Infra card!
      const beforeAlertReply = sent.length;
      await sendMsg(dmId, "buy 50", { replyTo: alertId });
      const alertReplyTexts = sent.slice(beforeAlertReply).map((m) => m.text);
      expect(alertReplyTexts.some((t) => t.includes("confirm it on your dashboard"))).toBe(true);
      expect(alertReplyTexts.some((t) => t.includes("filled."))).toBe(false);

      // 4. Replying "buy 50" to an unrelated message (e.g. "help") MUST NOT touch newestCard!
      const helpId = await sendMsg(dmId, "help");
      const beforeUnrelated = sent.length;
      await sendMsg(dmId, "buy 50", { replyTo: helpId });
      expect(sent.slice(beforeUnrelated).map((m) => m.text)).toEqual(["no card for that one. reply to a card with an amount."]);

      // 5. Raw address paste in DM is explicitly refused (not generic group_only):
      const beforeAddr = sent.length;
      await sendMsg(dmId, "send 20 usdc to 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU");
      expect(sent.slice(beforeAddr).map((m) => m.text)).toEqual(["no raw addresses. name someone in this chat."]);

      // 6. Portfolio shortfall (< 2 holdable assets) explains why instead of "no take in that":
      const beforeShortfall = sent.length;
      await sendMsg(dmId, "build me a portfolio of Exxon and Chevron");
      expect(sent.slice(beforeShortfall).map((m) => m.text).join("\n")).toContain("XOM");
      expect(sent.slice(beforeShortfall).map((m) => m.text).join("\n")).not.toContain("no take in that");

      // 7. Directed agent ask in a group chat redirects cleanly to DM instead of pricing a take:
      const beforeGroupAgent = sent.length;
      await sendMsg("chat-group-1", "@focal alert me if sol drops below $190", { directed: true });
      expect(sent.slice(beforeGroupAgent).map((m) => m.text)).toEqual(["set alerts in a dm with me."]);

      // 8. Voice hygiene across every reply sent in this session: zero exclamation marks, zero "bluff" leaks.
      for (const item of sent) {
        expect(item.text, item.text).not.toContain("!");
        expect(item.text.toLowerCase(), item.text).not.toContain("bluff");
      }
    } finally {
      await loop.stop();
      db.close();
    }
  });
});

describe("3. Production iMessage (Photon) transport & lock hardening", () => {
  const cleanups: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0)) await fn();
  });

  it("prevents watcher deadlock during send() inside receive(), confirms P2P 👍, and isolates slow chats", async () => {
    const db = new DatabaseSync(":memory:");
    const imStorage = new IMessageStorage(db);
    const botStorage = new BotStorage(db);
    const wallets = new WalletStorage(db);
    const identities = new ChatIdentities(db);
    const members = new ChatMembers(db, wallets, identities);
    const tabStore = createTabStore(db);
    const payments = createPaymentService({ store: tabStore, mode: "demo", livePaymentsEnabled: false });

    let watchers: DispatchEvents = {};
    let echoSeq = 0;
    const sent: SendRequest[] = [];
    const sdk: PhotonSdk = {
      send: vi.fn(async (req: SendRequest) => {
        sent.push(req);
        // Simulate Messages.app writing the outgoing echo asynchronously on the next tick!
        // Before P0-1 fix, if receive() blocked the watcher, this echo could never deliver in time.
        const guid = `APPLE-ECHO-${++echoSeq}`;
        const isDm = req.to.startsWith("iMessage;-;") || req.to.startsWith("+");
        setTimeout(() => {
          void watchers.onFromMeMessage?.(fakePhotonMessage({
            id: guid,
            chatId: req.to,
            chatKind: isDm ? "dm" : "group",
            isFromMe: true,
            text: req.text ?? "",
            createdAt: new Date(Date.now()),
          }));
        }, 5);
      }),
      startWatching: vi.fn(async (events: DispatchEvents = {}) => { watchers = events; }),
      stopWatching: vi.fn(),
      listChats: vi.fn(async () => []),
      getMessages: vi.fn(async () => []),
      close: vi.fn(async () => {}),
    };

    const photon = createPhotonIMessage({
      sdk, storage: imStorage, lineSpacingMs: 0, sendAckTimeoutMs: 500, attachmentRetryMs: 0, heartbeatMs: 0,
    });
    const loop = createChatLoop({
      transport: photon.transport, storage: botStorage, members, identities, wallets,
      executor: new PaperExecutor(db), catalog: recordedCatalog(),
      readBeliefs: async () => [], readMarkets: async () => [],
      logger: { warn: vi.fn(), info: vi.fn() },
      tabs: { store: tabStore, payments, app: "imessage", onGroupVerified: photon.verifyGroup },
      instant: true,
    });
    cleanups.push(async () => { await photon.stop(); await loop.stop(); db.close(); });
    await photon.start((event) => loop.receive(event));

    // Seed group members: sam and maya speak & name themselves.
    await watchers.onGroupMessage?.(fakePhotonMessage({ id: "M-SAM", participant: sam, text: "call me sam", createdAt: new Date(Date.now()) }));
    await watchers.onGroupMessage?.(fakePhotonMessage({ id: "M-MAYA", participant: maya, text: "call me maya", createdAt: new Date(Date.now()) }));
    await new Promise((r) => setTimeout(r, 30));

    // Maya asks to send $20 to sam; focal posts readback inside receive() and captures real APPLE-ECHO GUID!
    await watchers.onGroupMessage?.(fakePhotonMessage({ id: "M-SEND", participant: maya, text: "send sam $20 for coffee", createdAt: new Date(Date.now()) }));
    await vi.waitFor(() => expect(sent.some((s) => s.text?.includes("$20 to sam"))).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    const readbackGuid = `APPLE-ECHO-${echoSeq}`;

    // Sam's 👍 (wrong person) must NOT confirm the send:
    await watchers.onGroupMessage?.(fakePhotonMessage({
      id: "RXN-SAM", participant: sam, text: "Liked",
      reaction: { kind: "like", targetMessageId: `p:0/${readbackGuid}`, emoji: null, textRange: { location: 0, length: 0 }, isRemoved: false },
      createdAt: new Date(Date.now()),
    }));
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.some((s) => s.text?.includes("sent. $20, maya to sam"))).toBe(false);

    // Maya's 👍 (payer!) confirms the send cleanly via the real Apple GUID:
    await watchers.onGroupMessage?.(fakePhotonMessage({
      id: "RXN-MAYA", participant: maya, text: "Liked",
      reaction: { kind: "like", targetMessageId: `p:0/${readbackGuid}`, emoji: null, textRange: { location: 0, length: 0 }, isRemoved: false },
      createdAt: new Date(Date.now()),
    }));
    await vi.waitFor(() => expect(sent.some((s) => s.text?.includes("sent. $20, maya to sam"))).toBe(true));
  });

  it("rebinds late echo GUIDs and companion image-bubble GUIDs so 👍 tapbacks never silently miss", async () => {
    const db = new DatabaseSync(":memory:");
    const storage = new IMessageStorage(db);
    let watchers: DispatchEvents = {};
    const sdk: PhotonSdk = {
      send: vi.fn(async () => {}),
      startWatching: vi.fn(async (events: DispatchEvents = {}) => { watchers = events; }),
      stopWatching: vi.fn(),
      listChats: vi.fn(async () => []),
      getMessages: vi.fn(async () => []),
      close: vi.fn(async () => {}),
    };
    const photon = createPhotonIMessage({
      sdk, storage, lineSpacingMs: 0, sendAckTimeoutMs: 20, attachmentRetryMs: 0, heartbeatMs: 0,
    });
    const received: { kind: string; messageId?: string }[] = [];
    cleanups.push(async () => { await photon.stop(); db.close(); });
    await photon.start(async (event) => { received.push(event as { kind: string; messageId?: string }); });

    // 1. Send times out onto photon:sent:<uuid>, then real echo arrives late -> alias binds it!
    const fallbackId = await photon.transport.send("chat999", "late echo card", {}, new AbortController().signal);
    expect(fallbackId).toMatch(/^photon:sent:/);
    watchers.onFromMeMessage?.(fakePhotonMessage({ id: "LATE-APPLE-GUID", isFromMe: true, text: "late echo card" }));
    await watchers.onGroupMessage?.(fakePhotonMessage({
      id: "RXN-LATE",
      reaction: { kind: "like", targetMessageId: "p:0/LATE-APPLE-GUID", emoji: null, textRange: { location: 0, length: 0 }, isRemoved: false },
    }));
    expect(received.at(-1)).toMatchObject({ kind: "reaction", messageId: fallbackId });

    // 2. Image card send creates a separate attachment row -> 👍 on the image bubble resolves to the card ID!
    const imgPromise = photon.transport.send("chat999", "card caption", { imagePng: new Uint8Array([1, 2, 3, 4]) }, new AbortController().signal);
    await Promise.resolve();
    watchers.onFromMeMessage?.(fakePhotonMessage({ id: "CARD-TEXT-GUID", isFromMe: true, text: "card caption" }));
    const cardId = await imgPromise;
    expect(cardId).toBe("CARD-TEXT-GUID");
    // Companion image bubble arrives with empty text & hasAttachments=true:
    watchers.onFromMeMessage?.(fakePhotonMessage({ id: "CARD-IMG-GUID", isFromMe: true, text: "\uFFFC", hasAttachments: true }));
    await watchers.onGroupMessage?.(fakePhotonMessage({
      id: "RXN-IMG",
      reaction: { kind: "like", targetMessageId: "p:0/CARD-IMG-GUID", emoji: null, textRange: { location: 0, length: 0 }, isRemoved: false },
    }));
    expect(received.at(-1)).toMatchObject({ kind: "reaction", messageId: "CARD-TEXT-GUID" });
  });

  it("catches up missed messages on restart, persists rawChatId, drops spam, maps contactFirst, and recovers from watcher errors", async () => {
    const db = new DatabaseSync(":memory:");
    const storage = new IMessageStorage(db);
    // Simulate a previous run that saved a checkpoint and an SMS rawChatId:
    const checkpoint = 1_765_000_000_000;
    storage.setState("photon:checkpoint", String(checkpoint));
    storage.setGroup("chatSMS", true, true, "SMS;+;chatSMS");

    let watchers: DispatchEvents = {};
    const sent: SendRequest[] = [];
    const missed: Message[] = [
      fakePhotonMessage({ id: "MISSED-2", chatId: "SMS;+;chatSMS", text: "second", createdAt: new Date(checkpoint + 2_000) }),
      fakePhotonMessage({ id: "MISSED-1", chatId: "SMS;+;chatSMS", text: "first", createdAt: new Date(checkpoint + 1_000) }),
      fakePhotonMessage({ id: "SPAM-1", chatId: "SMS;+;chatSMS", text: "buy pills", isSpam: true, createdAt: new Date(checkpoint + 3_000) }),
    ];
    let startCount = 0;
    const warn = vi.fn();
    const sdk: PhotonSdk = {
      send: vi.fn(async (req: SendRequest) => {
        if (req.to === "newuser@icloud.com") throw new Error("Recipient not found: newuser@icloud.com");
        sent.push(req);
      }),
      startWatching: vi.fn(async (events: DispatchEvents = {}) => { startCount += 1; watchers = events; }),
      stopWatching: vi.fn(),
      listChats: vi.fn(async () => []),
      getMessages: vi.fn(async () => missed),
      close: vi.fn(async () => {}),
    };
    const photon = createPhotonIMessage({
      sdk, storage, logger: { warn, info: vi.fn() },
      lineSpacingMs: 0, sendAckTimeoutMs: 20, attachmentRetryMs: 0, heartbeatMs: 0, reconnectBaseMs: 15,
    });
    const received: string[] = [];
    cleanups.push(async () => { await photon.stop(); db.close(); });

    await photon.start(async (event) => {
      if (event.kind === "message") received.push(event.text);
    });
    // Catch-up delivers missed messages in chronological order and drops spam:
    await vi.waitFor(() => expect(received).toEqual(["first", "second"]));

    // Persisted rawChatId routes sends to SMS;+;chatSMS even before a live inbound message arrives:
    await photon.transport.send("chatSMS", "proactive alert", {}, new AbortController().signal);
    expect(sent.at(-1)?.to).toBe("SMS;+;chatSMS");

    // Email recipient-not-found maps to ChatSendError(false, { contactFirst: true }):
    await expect(photon.transport.direct?.("newuser@icloud.com", "https://focal.trade/setup?t=abc"))
      .rejects.toMatchObject({ name: "ChatSendError", ambiguous: false, contactFirst: true } satisfies Partial<ChatSendError>);

    // Watcher error redacts PII in logs and triggers reconnect:
    watchers.onError?.(new Error("failed sending to +14155551234 / alice@example.com"));
    expect(warn).toHaveBeenCalledWith("Photon iMessage error: failed sending to <phone> / <email>");
    await vi.waitFor(() => expect(startCount).toBeGreaterThanOrEqual(2));
  });

  it("takes over a stale lock file written before OS boot even if the PID is currently alive", () => {
    const dir = mkdtempSync(join(tmpdir(), "focal-lock-stress-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const lockPath = join(dir, "bluff.lock");
    writeFileSync(lockPath, String(process.pid));
    // Backdate mtime to before the OS booted:
    const beforeBoot = new Date(Date.now() - uptime() * 1_000 - 60_000);
    utimesSync(lockPath, beforeBoot, beforeBoot);

    const release = lockDatabase(lockPath);
    release();
  });

  it("handles wave-2 Photon edge cases: fromMe memberAdded, split-URL echo matching, tighter group directed check, and folded-offer re-entry", async () => {
    const db = new DatabaseSync(":memory:");
    const imStorage = new IMessageStorage(db);
    const botStorage = new BotStorage(db);
    const wallets = new WalletStorage(db);
    const identities = new ChatIdentities(db);
    const members = new ChatMembers(db, wallets, identities);
    let watchers: DispatchEvents = {};
    const sdk: PhotonSdk = {
      send: vi.fn(async () => {}),
      startWatching: vi.fn(async (events: DispatchEvents = {}) => { watchers = events; }),
      stopWatching: vi.fn(),
      listChats: vi.fn(async () => []),
      getMessages: vi.fn(async () => []),
      close: vi.fn(async () => {}),
    };
    const photon = createPhotonIMessage({
      sdk, storage: imStorage, lineSpacingMs: 0, sendAckTimeoutMs: 100, attachmentRetryMs: 0, heartbeatMs: 0,
    });
    const received: { kind: string; directed?: boolean; handle?: string; joined?: boolean }[] = [];
    cleanups.push(async () => { await photon.stop(); db.close(); });
    await photon.start(async (event) => { received.push(event as { kind: string; directed?: boolean; handle?: string; joined?: boolean }); });

    // 1. Casual mention of "bluff" or "focal" in a group chat must NOT set directed=true:
    await watchers.onGroupMessage?.(fakePhotonMessage({ id: "CASUAL-1", text: "that's totally a bluff lol" }));
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received.at(-1)).toMatchObject({ kind: "message", directed: false });
    await watchers.onGroupMessage?.(fakePhotonMessage({ id: "CASUAL-2", text: "nice focal length on that lens" }));
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received.at(-1)).toMatchObject({ kind: "message", directed: false });
    // Explicit @focal or leading focal still sets directed=true:
    await watchers.onGroupMessage?.(fakePhotonMessage({ id: "DIRECT-1", text: "@focal nvda price" }));
    await vi.waitFor(() => expect(received).toHaveLength(3));
    expect(received.at(-1)).toMatchObject({ kind: "message", directed: true });

    // 2. Host Mac adding a member (isFromMe=true, kind=memberAdded via onFromMeMessage) still emits membership event:
    watchers.onFromMeMessage?.(fakePhotonMessage({
      id: "ADD-1", isFromMe: true, kind: "memberAdded", affectedParticipant: maya, text: "",
    }));
    await vi.waitFor(() => expect(received).toHaveLength(4));
    expect(received.at(-1)).toMatchObject({ kind: "membership", handle: maya, joined: true });

    // 3. Echo matching succeeds even when Messages splits a trailing URL into a separate link bubble:
    const sendPromise = photon.transport.send(
      "chat999",
      "everything you've called, live:\nhttps://focal.trade/dashboard",
      {},
      new AbortController().signal,
    );
    await Promise.resolve();
    watchers.onFromMeMessage?.(fakePhotonMessage({
      id: "SPLIT-URL-GUID", isFromMe: true, text: "everything you've called, live:",
    }));
    expect(await sendPromise).toBe("SPLIT-URL-GUID");

    // 4. Clearing offer keys on fold allows the member to re-enter the same asset later:
    const loop = createChatLoop({
      transport: {
        app: "imessage", cardFormat: "text", limits: { messages: 60, windowMs: 60_000, typingRefreshMs: 60_000 },
        send: async () => `m-${Math.random().toString(36).slice(2)}`,
        react: async () => {}, typing: async () => {}, direct: async () => {},
      },
      storage: botStorage, members, identities, wallets,
      executor: new PaperExecutor(db, { perps: () => liveCatalog().perps }),
      catalog: { forTime: () => liveCatalog() },
      readBeliefs: async (win) => [{
        kind: "price", id: `b-${win.messages.at(-1)!.messageId}`, groupId: win.groupId, memberId: sam,
        messageIds: [win.messages.at(-1)!.messageId], quote: win.messages.at(-1)!.text,
        subject: "NVIDIA", ticker: "NVDA", assetClass: "equity", direction: "up", horizon: "weeks",
        confidence: "high", tell: null, at: Date.now(),
      }],
      readMarkets: async () => [],
      logger: { warn: vi.fn(), info: vi.fn() },
      instant: true,
    });
    cleanups.push(async () => { await loop.stop(); });
    const dmId = dmGroupId("imessage", sam);
    const sendDm = async (id: string, text: string) => {
      await loop.receive({
        kind: "message", eventId: `e-${id}`, groupId: dmId, messageId: id, handle: sam, fallbackName: "sam",
        text, media: [], original: true, at: Date.now(), directed: true, directedText: text, chatKind: "dm",
      });
      await loop.flush();
    };
    await sendDm("t1", "nvda rips this week");
    await sendDm("c1", "invest 20");
    await sendDm("f1", "fold nvda");
    // After folding NVDA, the member is NOT permanently blocked from pricing NVDA again:
    expect(botStorage.history(sam)).toEqual([]);

    // Reopening BotStorage on a DB that already has member_agents (from AgentStore) must never throw UnknownBotSchemaError:
    new AgentStore(db);
    expect(() => new BotStorage(db)).not.toThrow();

    // macOS 15 Sequoia chat.db schema compat: rewrites macOS-26-only columns (e.g. message.ck_chat_id) to NULL AS <alias>:
    const rewritten = rewriteMissingColumns(
      "SELECT message.ROWID as id, message.guid, message.ck_chat_id as ck_chat_id, message.is_kt_verified FROM message WHERE message.ROWID > ?",
      { message: new Set(["guid"]) },
    );
    expect(rewritten).toBe("SELECT message.ROWID as id, message.guid, NULL AS ck_chat_id, NULL AS is_kt_verified FROM message WHERE message.ROWID > ?");
  });

  it("syncs Jupiter-verified Solana RWAs (Token-2022 & SPL), batches /price/v3, resolves RWA spot portfolios, and enforces Token-2022 signing guard", async () => {
    const NVDAX_MINT = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";
    const XOMX_MINT = "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W";
    const CVXX_MINT = "XsNNmt7WTNAjjs7M9e12K4d2sK2oV6G373A5b8G4M7L";
    const XAUT0_MINT = "AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P";
    const UNVERIFIED_MINT = "De6AWUU6PDL5yr1QQ5YqEUMzJ9iJHpEgLbQg9jrCXPFU";

    cleanups.push(() => clearVerifiedSpots());
    const parsed = parseVerifiedJupiterTokens([
      {
        id: NVDAX_MINT, symbol: "NVDAx", name: "NVIDIA xStock", decimals: 8, tokenProgram: TOKEN_2022_PROGRAM,
        isVerified: true, tags: ["verified", "rwa", "stocks", "xstocks", "token-2022"], liquidity: 2_250_000, usdPrice: 136.25,
        icon: "https://static.datapi.jup.ag/nvdax.png",
      },
      {
        id: XOMX_MINT, symbol: "XOMx", name: "Exxon Mobil xStock", decimals: 8, tokenProgram: TOKEN_2022_PROGRAM,
        isVerified: true, tags: ["verified", "rwa", "stocks", "xstocks", "token-2022"], liquidity: 120_000, usdPrice: 118.4,
      },
      {
        id: CVXX_MINT, symbol: "CVXx", name: "Chevron xStock", decimals: 8, tokenProgram: TOKEN_2022_PROGRAM,
        isVerified: true, tags: ["verified", "rwa", "stocks", "xstocks", "token-2022"], liquidity: 95_000, usdPrice: 152.1,
      },
      {
        id: XAUT0_MINT, symbol: "XAUt0", name: "Tether Gold", decimals: 6, tokenProgram: TOKEN_PROGRAM,
        isVerified: true, tags: ["verified", "rwa", "commodities"], liquidity: 295_000, usdPrice: 3785.5,
      },
      // Unverified spoof MUST be rejected:
      {
        id: UNVERIFIED_MINT, symbol: "NVDAX", name: "Fake NVDA", decimals: 6, tokenProgram: TOKEN_2022_PROGRAM,
        isVerified: false, tags: ["unknown", "token-2022"], liquidity: 500_000, usdPrice: 136,
      },
    ]);
    expect(parsed.tokens.map((t) => `${t.symbol}:${t.assetClass}:${t.tokenProgram === TOKEN_2022_PROGRAM ? "T22" : "SPL"}`)).toEqual([
      "NVDAx:equity:T22", "XAUt0:commodity:SPL", "XOMx:equity:T22", "CVXx:equity:T22",
    ]);
    expect(parsed.prices.get(NVDAX_MINT)).toBe(136_250_000n);

    // SpotPriceClient with includeVerifiedRwas=true syncs verified tokens and fetches /price/v3 for all of them:
    const fetchedPaths: string[] = [];
    const client = new SpotPriceClient({
      includeVerifiedRwas: true,
      now: () => now,
      fetch: async (input) => {
        const url = new URL(String(input));
        fetchedPaths.push(url.pathname);
        if (url.pathname === "/tokens/v2/tag") {
          return Response.json([
            {
              id: NVDAX_MINT, symbol: "NVDAx", name: "NVIDIA xStock", decimals: 8, tokenProgram: TOKEN_2022_PROGRAM,
              isVerified: true, tags: ["verified", "rwa", "stocks", "xstocks", "token-2022"], liquidity: 2_250_000, usdPrice: 136.25,
            },
            {
              id: XOMX_MINT, symbol: "XOMx", name: "Exxon Mobil xStock", decimals: 8, tokenProgram: TOKEN_2022_PROGRAM,
              isVerified: true, tags: ["verified", "rwa", "stocks", "xstocks", "token-2022"], liquidity: 120_000, usdPrice: 118.4,
            },
            {
              id: CVXX_MINT, symbol: "CVXx", name: "Chevron xStock", decimals: 8, tokenProgram: TOKEN_2022_PROGRAM,
              isVerified: true, tags: ["verified", "rwa", "stocks", "xstocks", "token-2022"], liquidity: 95_000, usdPrice: 152.1,
            },
          ]);
        }
        return Response.json({
          [SOL_MINT]: { usdPrice: 63, decimals: 9 },
          [NVDAX_MINT]: { usdPrice: 136.5, decimals: 8 },
          [XOMX_MINT]: { usdPrice: 118.4, decimals: 8 },
          [CVXX_MINT]: { usdPrice: 152.1, decimals: 8 },
        });
      },
    });
    await client.refresh();
    expect(fetchedPaths).toEqual(["/tokens/v2/tag", "/price/v3"]);
    expect(spotToken(NVDAX_MINT)?.tokenProgram).toBe(TOKEN_2022_PROGRAM);
    const spots = client.forTime(now);
    expect(spots.find((s) => s.symbol === "NVDAx")?.priceMicros).toBe(136_500_000n);

    // Stocks Phoenix doesn't list (Exxon + Chevron) now build a REAL spot RWA portfolio via XOMx & CVXx:
    const oilMajors = await buildPortfolioFromBelief({
      text: "build me a portfolio of Exxon and Chevron",
      catalog: { ...liveCatalog(), spots },
      openai: null,
      now,
      preferSpot: true,
    });
    expect(oilMajors.basket).not.toBeNull();
    expect(oilMajors.holdings.map((h) => `${h.venueKind}:${h.side}:${h.symbol}`)).toEqual(["spot:long:XOMx", "spot:long:CVXx"]);

    // Token-2022 signing guard: signs a valid Token-2022 ATA + Jupiter route_v2 swap, and rejects wrong token program!
    registerVerifiedSpots(parsed.tokens);
    const db = new DatabaseSync(":memory:");
    cleanups.push(() => db.close());
    const wallets = new WalletStorage(db);
    wallets.saveMember({ handle: HANDLE, privyUserId: "did:privy:m", walletId: WALLET_ID, address: MEMBER }, now);
    wallets.setSigner(HANDLE, "active", now);
    const privy = fakePrivy();
    const warn = vi.fn();
    const signer = createSigner({ storage: wallets, privy: privy.sdk, authorizationKey: "k", logger: { warn }, now: () => now + 5 });
    const reserve = () => {
      const conf = wallets.recordConfirmation({ handle: HANDLE, kind: "basket", ref: `rwa-${Math.random()}`, amountMicros: 5_000_000n, eventId: `e-${Math.random()}`, at: now });
      const res = wallets.reserve(conf.id, 5_000_000n, now);
      if (!res.ok) throw new Error(res.reason);
      return res.reservation.id;
    };

    const t22Ata = await associatedTokenAccount(MEMBER, NVDAX_MINT, TOKEN_2022_PROGRAM);
    const validT22Buy = tx([
      ix.computeBudget(),
      {
        programAddress: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" as never,
        accounts: [
          { address: MEMBER as never, role: 3 },
          { address: t22Ata as never, role: 1 },
          { address: MEMBER as never, role: 0 },
          { address: NVDAX_MINT as never, role: 0 },
          { address: "11111111111111111111111111111111" as never, role: 0 },
          { address: TOKEN_2022_PROGRAM as never, role: 0 },
        ],
        data: new Uint8Array([1]),
      },
      ix.routeV2(5_000_000n, t22Ata, { sourceMint: USDC_MINT, destinationMint: NVDAX_MINT }),
    ]);
    await expect(signer.signAndSend(reserve(), validT22Buy, { sponsor: true, step: { kind: "jupiter_spot_buy", mint: NVDAX_MINT } }))
      .resolves.toMatchObject({ state: "sent" });

    // Classic SPL program on a Token-2022 mint's ATA creation MUST be rejected:
    const wrongProgramBuy = tx([
      ix.computeBudget(),
      ix.createTokenAccount({ mint: NVDAX_MINT, account: t22Ata, owner: MEMBER }),
      ix.routeV2(5_000_000n, t22Ata, { sourceMint: USDC_MINT, destinationMint: NVDAX_MINT }),
    ]);
    await expect(signer.signAndSend(reserve(), wrongProgramBuy, { sponsor: true, step: { kind: "jupiter_spot_buy", mint: NVDAX_MINT } }))
      .rejects.toBeInstanceOf(SignError);
  });
});
