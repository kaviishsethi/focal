// The social game end to end in a paper chat: fades, folds, the boards, receipts and belief logs,
// through the same chat loop as calls.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { combineThesis, config, decideOffer, fadeBasket, legsByPart, partOf } from "../../src/basket/index.ts";
import { isOpenEvent, quoteClaim } from "../../src/basket/event.ts";
import { renderOffer } from "../../src/basket/render.ts";
import type { Basket, Belief, EventBelief } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import type { CatalogProvider } from "../../src/bot/catalog.ts";
import {
  commandText, isCommand, isExplicitPriceTrigger, parseCall, parseCallOption, parseFade, parseFold, parseLookup,
  parseSocialCommand, parseTrigger,
} from "../../src/bot/commands.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { readGroupState } from "../../src/bot/group-state.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { handleFallback } from "../../src/bot/transport.ts";
import type { ChatTransport, InboundMessage } from "../../src/bot/transport.ts";
import { createReceiptService } from "../../src/receipts/index.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import { SocialStorage } from "../../src/social/index.ts";
import { evaluateBeliefOutcome } from "../../src/social/scores.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { openHoldings } from "../../src/tracking/holdings.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const groupId = "group-1";
const sam = "+14155550001";
const maya = "+14155550002";
const quote = "lol jensen's cooking again, i'm not selling";
const paper = "paper mode. no real money moves.";

describe("commands", () => {
  it("reads one-leg calls, and leaves plain calls to parseCall", () => {
    expect(parseCallOption("call perp")).toEqual({ call: { kind: "plain" }, keep: "perp" });
    expect(parseCallOption("Call 20 event")).toEqual({ call: { kind: "amount", amountMicros: 20_000_000n }, keep: "event" });
    expect(parseCallOption("call without event")).toEqual({ call: { kind: "plain" }, keep: "perp" });
    expect(parseCallOption("call $7.50 without perp")).toEqual({ call: { kind: "amount", amountMicros: 7_500_000n }, keep: "event" });
    for (const text of ["call", "call 20", "call it", "call perp\n", "call 20%perp"]) expect(parseCallOption(text)).toBeUndefined();
    expect(parseCall("call 20")).toEqual({ kind: "amount", amountMicros: 20_000_000n });
  });

  it("reads fades by parseCall's rules", () => {
    expect(parseFade("fade")).toEqual({ kind: "plain" });
    expect(parseFade("fade $20")).toEqual({ kind: "amount", amountMicros: 20_000_000n });
    expect(parseFade("FADE 7.50")).toEqual({ kind: "amount", amountMicros: 7_500_000n });
    expect(parseFade("fade 999999")).toEqual({ kind: "too_big" });
    for (const text of ["fade it", "fade -5", "fade 20%", "fade\n20", "fade 0"]) expect(parseFade(text)).toBeUndefined();
  });

  it("reads folds", () => {
    expect(parseFold("fold")).toEqual({ kind: "fold" });
    expect(parseFold("Close")).toEqual({ kind: "fold" });
    expect(parseFold("cash out")).toEqual({ kind: "fold" });
    expect(parseFold("fold $nvda")).toEqual({ kind: "fold", symbol: "NVDA" });
    expect(parseFold("close nvda")).toEqual({ kind: "fold", symbol: "NVDA" });
    for (const text of ["fold nvda now", "close the door", "fold\nnvda"]) expect(parseFold(text)).toBeUndefined();
  });

  it("reads the board commands alone on a line", () => {
    expect(parseSocialCommand("Board")).toBe("board");
    expect(parseSocialCommand("my  bets")).toBe("bags");
    expect(parseSocialCommand("all talk")).toBe("all_talk");
    expect(parseSocialCommand("fades")).toBe("rivalries");
    expect(parseSocialCommand("digest")).toBe("recap");
    expect(parseSocialCommand("bets")).toBe("bags");
    expect(parseSocialCommand("receipts")).toBe("receipts");
    for (const text of ["the board", "bags?", "board\n"]) expect(parseSocialCommand(text)).toBeUndefined();
  });
});

describe("triggers", () => {
  it("answers to focal: \"focal that\", \"@focal …\" and \"focal board\" read as \"bluff\" always has", () => {
    for (const text of ["focal that", "Focal this", "@focal", "@FocalBot", "@focal, focal that"]) {
      expect(parseTrigger(text)).toEqual({ take: "" });
    }
    expect(parseTrigger("focal that: sol clears 250 by new year")).toEqual({ take: "sol clears 250 by new year" });
    expect(parseTrigger("@focal nvda to 200")).toEqual({ take: "nvda to 200" });
    expect(isExplicitPriceTrigger("focal that")).toBe(true);
    expect(isExplicitPriceTrigger("@focal nvda to 200")).toBe(false);

    expect(commandText("focal board")).toBe("board");
    expect(commandText("@focal bags")).toBe("bags");
    expect(parseSocialCommand(commandText("focal, board"))).toBe("board");
    expect(parseSocialCommand("focal board")).toBeUndefined();
    expect(["focal board", "@FocalBot bags", "focal: fade 3", "Focal, call 20"].map(isCommand)).toEqual([true, true, true, true]);
    expect(["focal", "focal point", "call me sam", "focal nvda rips"].map(isCommand)).toEqual([false, false, false, false]);

    // "@focal why is nvda moving?" is a mention whose words are a neutral lookup, never a pricing ask.
    const asked = "@focal why is nvda moving?";
    expect(isExplicitPriceTrigger(asked)).toBe(false);
    expect(parseLookup(parseTrigger(asked)!.take)).toMatchObject({ kind: "catalyst", subject: "nvda" });

    // The old name still works everywhere, so existing chats don't break.
    expect(commandText("@bluff board")).toBe("board");
    expect(parseTrigger("@bluff why is nvda moving?")).toEqual({ take: "why is nvda moving?" });
  });

  it("leaves chatter that only mentions focal alone", () => {
    for (const text of ["the focal point", "focal that's wild", "focally", "email@focal.example", "focals this"]) {
      expect(parseTrigger(text)).toBeUndefined();
    }
  });

  it("reads an ask to price a take now, with the take after it or none", () => {
    for (const text of ["bluff that", "Bluff this", "price this", "bet on that", "  BET ON  THIS!", "@bluff", "@BluffBot"]) {
      expect(parseTrigger(text)).toEqual({ take: "" });
    }
    expect(parseTrigger("price this: nvda to 200 by friday")).toEqual({ take: "nvda to 200 by friday" });
    expect(parseTrigger("bluff that - btc rips and the fed cuts")).toEqual({ take: "btc rips and the fed cuts" });
    expect(parseTrigger("bet on this — fed cuts in dec")).toEqual({ take: "fed cuts in dec" });
    expect(parseTrigger("@bluff nvda to 200")).toEqual({ take: "nvda to 200" });
    expect(parseTrigger("@BluffBot, bluff this")).toEqual({ take: "" });
  });

  it("leaves chatter that only mentions the words alone", () => {
    for (const text of ["i'd bluff that hand", "price this out later", "that's a bluff", "bluffing", "bluff thats wild", "email@bluff.example"]) {
      expect(parseTrigger(text)).toBeUndefined();
    }
  });

  it("reads the dashboard command and its aliases, and stays a command ahead of a trigger", () => {
    for (const text of ["dashboard", "Portfolio", "my baskets", "web"]) expect(parseSocialCommand(text)).toBe("dashboard");
    expect(parseSocialCommand(commandText("@bluff dashboard"))).toBe("dashboard");
    expect(parseSocialCommand(commandText("bluff, portfolio"))).toBe("dashboard");
  });
});

describe("fadeBasket", () => {
  const catalog = recordedCatalog().forTime(start);
  const priceBelief: Belief = {
    kind: "price", id: "b-1", groupId, memberId: sam, messageIds: ["1"], quote, subject: "NVIDIA", ticker: null,
    assetClass: "equity", direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: start,
  };

  it("flips a perp and its belief, sized inside the card's perp", () => {
    const offered = decideOffer(priceBelief, [], catalog, start);
    if (offered.kind !== "offer") throw new Error("NVDA has a card");
    const faded = fadeBasket(offered.basket, catalog, start);
    if (faded.kind !== "basket") throw new Error(faded.reason);
    const [card] = offered.basket.legs;
    const [fade] = faded.basket.legs;
    expect(card).toMatchObject({ kind: "perp", side: "long" });
    expect(fade).toMatchObject({ kind: "perp", side: "short", symbol: "NVDA" });
    expect(fade?.kind === "perp" && card?.kind === "perp" && fade.collateral <= card.collateral).toBe(true);
    expect(faded.basket.belief).toMatchObject({ kind: "price", direction: "down" });
    expect(faded.basket.instrument).toBeNull();
    expect(fadeBasket(offered.basket, { ...catalog, asOf: start - config.maxCatalogAgeMs - 1 }, start)).toEqual({ kind: "none", reason: "stale_prices" });
  });

  it("takes the other outcome of the same market, under the same rules", () => {
    const market = catalog.events.find((m) => isOpenEvent(m, start) && quoteClaim(m, "yes") && quoteClaim(m, "no"));
    if (!market) throw new Error("The recorded catalog has a two-sided market");
    const belief: EventBelief = {
      kind: "event", id: "b-2", groupId, memberId: sam, messageIds: ["2"], quote: "it happens", claim: "it happens", stance: "yes",
      topics: ["it"], horizon: "weeks", confidence: "medium", tell: null, at: start,
    };
    const leg = quoteClaim(market, "yes")!;
    const basket: Basket = { belief, instrument: null, offeredAt: start, legs: [leg] };
    const faded = fadeBasket(basket, catalog, start);
    if (faded.kind !== "basket") throw new Error(faded.reason);
    expect(faded.basket.legs[0]).toMatchObject({ kind: "event", marketId: market.marketId, outcome: "no", rulesHash: leg.rulesHash });
    expect(faded.basket.belief).toMatchObject({ stance: "no" });
    expect(fadeBasket({ ...basket, legs: [{ ...leg, rulesHash: "changed" }] }, catalog, start))
      .toEqual({ kind: "none", reason: "market_changed" });
  });

  it("flips every leg and every belief of a thesis, each leg still backing its own part", () => {
    const market = catalog.events.find((m) => isOpenEvent(m, start) && quoteClaim(m, "yes") && quoteClaim(m, "no"));
    if (!market) throw new Error("The recorded catalog has a two-sided market");
    const nvda = decideOffer(priceBelief, [], catalog, start);
    if (nvda.kind !== "offer") throw new Error("NVDA has a card");
    const claim: EventBelief = {
      kind: "event", id: "b-3", groupId, memberId: sam, messageIds: ["1"], quote, claim: "it happens", stance: "yes",
      topics: ["it"], horizon: "weeks", confidence: "medium", tell: null, at: start,
    };
    const thesis = combineThesis([nvda.basket, { belief: claim, instrument: null, offeredAt: start, legs: [quoteClaim(market, "yes")!] }])!;
    expect(thesis.also?.map(({ belief }) => belief.id)).toEqual(["b-3"]);
    const faded = fadeBasket(thesis, catalog, start);
    if (faded.kind !== "basket") throw new Error(faded.reason);
    const flipped = faded.basket;
    expect(flipped.belief).toMatchObject({ id: "b-1", direction: "down" });
    expect(flipped.also).toMatchObject([{ belief: { id: "b-3", stance: "no" }, instrument: null }]);
    expect(flipped.legs).toHaveLength(thesis.legs.length);
    thesis.legs.forEach((leg, index) => {
      const fade = flipped.legs[index]!;
      expect(fade.kind).toBe(leg.kind);
      expect(fade.beliefId).toBe(leg.beliefId);
      expect(partOf(flipped, fade).belief.id).toBe(partOf(thesis, leg).belief.id);
      if (leg.kind === "perp" && fade.kind === "perp") expect(fade.side).toBe(leg.side === "long" ? "short" : "long");
      if (leg.kind === "event" && fade.kind === "event") {
        expect([fade.marketId, fade.outcome]).toEqual([leg.marketId, leg.outcome === "yes" ? "no" : "yes"]);
      }
    });
    expect(legsByPart(flipped).map((legs) => legs.length)).toEqual(legsByPart(thesis).map((legs) => legs.length));
  });
});

function harness(catalog: CatalogProvider = recordedCatalog()) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const identities = new ChatIdentities(db);
  const members = new ChatMembers(db, wallets, identities);
  const social = new SocialStorage(db);
  const execution = new ExecutionStorage(db);
  const receipts = createReceiptService({ db, env: {}, logger: { warn: vi.fn() }, loadSigner: async () => null });
  const posted: { text: string; replyTo?: string; id: string }[] = [];
  const reactions: { messageId: string; emoji: string }[] = [];
  let nextId = 1;
  const transport: ChatTransport = {
    app: "imessage",
    cardFormat: "text",
    limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
    send: vi.fn(async (_group, text, { replyTo }) => {
      const id = `bluff-${nextId++}`;
      posted.push({ text, replyTo, id });
      return id;
    }),
    react: async (_group, messageId, emoji) => { reactions.push({ messageId, emoji }); },
    typing: async () => {},
  };
  const beliefs = (window: ChatWindow): Belief[] => window.messages.filter((m) => m.text === quote).map((source) => ({
    kind: "price", id: `belief-${source.messageId}`, groupId: window.groupId, memberId: source.memberId,
    messageIds: [source.messageId], quote: source.text, subject: "NVIDIA", ticker: null, assetClass: "equity",
    direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: source.at,
  }));
  const readBeliefs = vi.fn(async (window: ChatWindow) => beliefs(window));
  const loop = createChatLoop({
    transport, storage, members, identities, wallets, executor: new PaperExecutor(db, { perps: (now) => catalog.forTime(now).perps }),
    catalog, readBeliefs, readMarkets: async () => [], logger: { warn: vi.fn(), info: vi.fn() }, random: () => 0,
    receipts, social, execution, publicUrl: "https://bluff.example",
  });
  let event = 0;
  const message = async (handle: string, text: string, extra: Partial<InboundMessage> = {}) => {
    const id = extra.messageId ?? `msg-${++event}`;
    const received = loop.receive({
      kind: "message", eventId: `event-${id}`, groupId, messageId: id, handle, fallbackName: handleFallback(handle),
      text, media: [], original: true, at: Date.now(), directed: false, directedText: text, ...extra,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await received;
    return id;
  };
  const react = async (handle: string, messageId: string) => {
    const received = loop.receive({
      kind: "reaction", eventId: `event-r-${++event}`, groupId, messageId, handle, fallbackName: handleFallback(handle),
      emoji: "👍", added: true, at: Date.now(),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await received;
  };
  for (const [handle, name] of [[sam, "sam"], [maya, "maya"]] as const) {
    wallets.saveMember({ handle, privyUserId: `p${handle}`, walletId: `w${handle}`, address: "addr" }, start);
    wallets.setSigner(handle, "active", start);
    wallets.setDisplayName(handle, name, start);
  }
  const since = () => posted.length;
  const said = (from: number) => posted.slice(from).map((post) => post.text);
  return { db, storage, members, identities, social, execution, receipts, catalog, loop, posted, reactions, readBeliefs, message, react, since, said };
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

/** Sam's take, read into a card. */
async function card(game: ReturnType<typeof harness>) {
  const take = await game.message(sam, quote);
  await vi.advanceTimersByTimeAsync(60_000);
  const row = game.db.prepare("SELECT id, messageId FROM offers WHERE memberId = ?").get(sam)!;
  return { take, offerId: String(row.id), cardId: String(row.messageId) };
}

describe("the game in chat", () => {
  it("logs and stamps each belief, with its ticker and the mark it was said at", async () => {
    h = harness();
    await card(h);
    const [snap] = h.social.snapshotsForGroup(groupId);
    const mark = h.catalog.forTime(start).perps.find((market) => market.symbol === "NVDA")!.mark;
    expect(snap).toMatchObject({ memberId: sam, kind: "price", symbol: "NVDA", direction: "up", entryMarkMicros: mark, called: false });
    await vi.waitFor(() => expect(h!.receipts.byGroup(groupId)).toHaveLength(1));
    expect(h.receipts.byGroup(groupId)[0]).toMatchObject({ memberId: sam, status: "local" });
  });

  it("fades a called card, says the rivalry, and holds one side per member", async () => {
    h = harness();
    const { cardId } = await card(h);
    await h.message(sam, "call 10", { replyTo: cardId });
    expect(h.social.snapshotsForGroup(groupId)[0]?.called).toBe(true);
    const from = h.since();
    const fade = await h.message(maya, "fade 10", { replyTo: cardId });
    expect(h.reactions).toContainEqual({ messageId: fade, emoji: "👀" });
    // $10 split across the short and the no: $4.92 of whole lots and Jupiter's $5.
    // What the fade bought and the rivalry it starts are one message, so its amount isn't said twice in a row.
    expect(h.said(from)).toEqual([[
      "filled. short nvda $4.92, no on nvda hits $176 by dec 31 $5. $0.08 stays in your wallet.",
      "sam's in on nvda, maya faded it for $9.92. both sides are on the board.",
      paper,
    ].join("\n")]);
    // The fade is recorded at its confirmed amount, as a call is.
    expect(h.social.fadesForGroup(groupId)).toMatchObject([{ handle: maya, amountMicros: 10_000_000n }]);

    const again = h.since();
    await h.message(maya, "fade 10", { replyTo: cardId });
    await h.message(maya, "call 10", { replyTo: cardId });
    await h.message(sam, "fade 10", { replyTo: cardId });
    expect(h.said(again)).toEqual([`you're already in.\n${paper}`, `you're already in.\n${paper}`, `you're already in.\n${paper}`]);

    // The fade is tracked on the card: same message, the other side.
    const held = openHoldings(h.db, h.execution);
    expect(held.map((holding) => [holding.handle, holding.cardId, holding.legs[0]!.kind === "perp" && holding.legs[0]!.side]))
      .toEqual([[sam, cardId, "long"], [maya, cardId, "short"]]);
  });

  it("says what a fade bought on its own when nobody's on the card's side yet", async () => {
    h = harness();
    const { cardId } = await card(h);
    const from = h.since();
    const fade = await h.message(maya, "fade 20", { replyTo: cardId });
    expect(h.reactions).toContainEqual({ messageId: fade, emoji: "👀" });
    expect(h.posted.slice(from)).toEqual([{
      text: `filled. short nvda $14.89, no on nvda hits $176 by dec 31 $5. $0.11 stays in your wallet.\n${paper}`, replyTo: fade, id: expect.any(String),
    }]);
  });

  it("asks how much on a plain fade, and fades nothing until an amount comes in reply", async () => {
    h = harness();
    const { cardId } = await card(h);
    await h.message(sam, "call 10", { replyTo: cardId });
    const from = h.since();
    const plain = await h.message(maya, "fade", { replyTo: cardId });
    expect(h.said(from)).toEqual([`how much? say fade 20. min $5.16.\n${paper}`]);
    expect(h.reactions).not.toContainEqual({ messageId: plain, emoji: "👀" });
    expect(h.social.fadesForGroup(groupId)).toEqual([]);
    expect(openHoldings(h.db, h.execution).map((holding) => holding.handle)).toEqual([sam]);
    // A bare amount in reply to that line is the fade it asked about.
    const asked = h.posted.at(-1)!.id;
    await h.message(maya, "10", { replyTo: asked, directed: true });
    expect(h.social.fadesForGroup(groupId)).toMatchObject([{ handle: maya, amountMicros: 10_000_000n }]);
    expect(openHoldings(h.db, h.execution).map((holding) => [holding.handle, holding.legs[0]!.kind === "perp" && holding.legs[0]!.side]))
      .toEqual([[sam, "long"], [maya, "short"]]);
  });

  it("answers the boards from one group state", async () => {
    h = harness();
    const { cardId } = await card(h);
    await h.message(sam, "call 10", { replyTo: cardId });
    await h.message(maya, "fade 12", { replyTo: cardId });
    const from = h.since();
    await h.message(maya, "bags");
    await h.message(sam, "board");
    await h.message(sam, "rivalries");
    await h.message(sam, "recap");
    await h.message(sam, "receipts");
    await h.message(sam, "bets");
    const [bags, board, rivalries, recap, receiptLines, bets] = h.said(from);
    // $12 is the no's $5 minimum and $7 of short: $6.97 of it in whole lots, valued at the book under what it cost.
    expect(bags).toBe(`maya. 1 open, 0 closed. $11.97 in, down $0.43.\nnvda -$0.43 (open)\n${paper}`);
    expect(board).toBe("leaderboard\nmaya -$0.43\nsam -$0.55\nhttps://bluff.example/g/group-1");
    expect(rivalries).toMatch(/^rivalries\nnvda: sam vs maya\. callers -\$0\.55, faders -\$0\.43\. faders lead\.$/);
    expect(recap).toMatch(/^recap\n2 baskets live, \$21\.89 in, down \$0\.97/);
    expect(receiptLines).toMatch(/^receipts\nsam: "lol jensen's cooking again, i'm not" kept here\. https:\/\/bluff\.example\/r\/[0-9a-f]{12}$/);
    expect(bets).toMatch(/^sam\. 1 open, 0 closed\./);
    // Commands never reach the reader.
    const read = h.readBeliefs.mock.calls.flatMap(([window]) => window.messages.map((m) => m.text));
    expect(read).not.toContain("board");
    expect(read).not.toContain("fade 12");

    const state = readGroupState({
      db: h.db, groupId, members: h.members, catalog: h.catalog.forTime(Date.now()), now: Date.now(), execution: h.execution, social: h.social,
    });
    expect(state.trades.map((trade) => [trade.memberName, trade.side, trade.spentMicros])).toEqual([["sam", "call", 9_920_000n], ["maya", "fade", 11_970_000n]]);
  });

  it("tells two members named sam apart in its replies by their last four digits, which the group already sees", async () => {
    h = harness();
    const sams = ["+15555550199", "+15555550123"];
    for (const handle of sams) h.members.setName("imessage", handle, "sam", start);
    for (const handle of sams) await h.message(handle, quote);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(h!.receipts.byGroup(groupId)).toHaveLength(2));
    const from = h.since();
    await h.message(sams[0]!, "receipts");
    const [heading, ...rows] = h.said(from)[0]!.split("\n");
    expect(heading).toBe("receipts");
    expect(rows.map((row) => row.split(":", 1)[0]).sort()).toEqual(["sam …0123", "sam …0199"]);
  });

  it("folds a member's newest basket at the mark, and then it's closed", async () => {
    h = harness();
    const { cardId } = await card(h);
    await h.message(sam, "call 10", { replyTo: cardId });
    const from = h.since();
    const fold = await h.message(sam, "fold nvda");
    expect(h.reactions).toContainEqual({ messageId: fold, emoji: "👀" });
    // The yes leg sells at the bid, under what it cost.
    expect(h.said(from)).toEqual([`folded nvda. you're down $0.90.\n${paper}`]);
    expect(openHoldings(h.db, h.execution)).toEqual([]);
    const after = h.since();
    await h.message(sam, "fold");
    await h.message(sam, "bags");
    expect(h.said(after)).toEqual([`nothing open to fold.\n${paper}`, `sam. 0 open, 1 closed. $9.92 in, down $0.90.\nnvda -$0.90 (closed)\n${paper}`]);
  });
});

describe("round 1 fixes", () => {
  it("keeps commands out of every later read, and answers commands addressed to bluff", async () => {
    h = harness();
    const { cardId } = await card(h);
    await h.message(sam, "call 10", { replyTo: cardId });
    await h.message(maya, "fade 12", { replyTo: cardId });
    const from = h.since();
    await h.message(sam, "bluff board", { directed: true });
    await h.message(maya, "@bluff bags", { directed: true });
    await h.message(maya, "Bluff, recap", { directed: true });
    const [board, bags, recap] = h.said(from);
    expect(board).toBe("leaderboard\nmaya -$0.43\nsam -$0.55\nhttps://bluff.example/g/group-1");
    expect(bags).toBe(`maya. 1 open, 0 closed. $11.97 in, down $0.43.\nnvda -$0.43 (open)\n${paper}`);
    expect(recap).toMatch(/^recap\n2 baskets live, \$21\.89 in, down \$0\.97\n/);
    // A later message's read sees the take and the chat, never the commands.
    await h.message(maya, "he says that every quarter");
    await vi.advanceTimersByTimeAsync(60_000);
    const read = h.readBeliefs.mock.calls.flatMap(([window]) => window.messages.map((m) => m.text));
    expect(read).toContain("he says that every quarter");
    for (const command of ["call 10", "fade 12", "bluff board", "@bluff bags", "Bluff, recap"]) expect(read).not.toContain(command);
    expect(parseSocialCommand("bluff board")).toBeUndefined();
    expect(["bluff board", "@BluffBot bags", "bluff: fade 3", "Bluff, call 20"].map(isCommand)).toEqual([true, true, true, true]);
    expect(["bluff", "bluffing board", "call me sam", "bluff nvda rips"].map(isCommand)).toEqual([false, false, false, false]);
    expect(commandText("@bluff bags")).toBe("bags");
  });

  it("withdraws an uncalled card whose take its author walks back, so no call lands on it", async () => {
    h = harness();
    h.readBeliefs.mockImplementation(async (window: ChatWindow) => {
      const jk = window.messages.findIndex((m) => /\bjk\b/.test(m.text));
      return window.messages.flatMap((m, index) => m.text === quote && (jk < 0 || index > jk) ? [{
        kind: "price" as const, id: `belief-${m.messageId}`, groupId: window.groupId, memberId: m.memberId, messageIds: [m.messageId],
        quote: m.text, subject: "NVIDIA", ticker: null, assetClass: "equity" as const, direction: "up" as const, horizon: "weeks" as const,
        confidence: "medium" as const, tell: null, at: m.at,
      }] : []);
    });
    const { offerId, cardId } = await card(h);
    await h.message(sam, "lmao jk i'm trolling");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.storage.offerStatus(offerId)).toBe("ignored");
    const from = h.since();
    await h.message(maya, "call 10", { replyTo: cardId });
    expect(h.said(from)).toEqual([`that one's gone.\n${paper}`]);
    expect(openHoldings(h.db, h.execution)).toEqual([]);
  });

  it("keeps a card the reader drops when its author never wrote again", async () => {
    h = harness();
    const { offerId } = await card(h);
    h.readBeliefs.mockImplementation(async () => []);
    await h.message(maya, "he says that every quarter");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readBeliefs).toHaveBeenCalledTimes(2);
    expect(h.storage.offerStatus(offerId)).toBe("open");
  });

  it("names what a fade actually put down in the rivalry line", async () => {
    h = harness();
    const { cardId } = await card(h);
    await h.message(sam, "call 10", { replyTo: cardId });
    await h.message(maya, "fade 12", { replyTo: cardId });
    const rivalry = h.posted.at(-1)!;
    // The announcement names what the fade actually put down: $12 is $11.97 once the short is whole lots.
    expect(rivalry.text.split("\n")).toEqual([
      "filled. short nvda $6.97, no on nvda hits $176 by dec 31 $5. $0.03 stays in your wallet.",
      "sam's in on nvda, maya faded it for $11.97. both sides are on the board.",
      paper,
    ]);
  });

  it("counts only live baskets as what's in, and says what closed ones made apart", async () => {
    h = harness();
    const { cardId } = await card(h);
    await h.message(sam, "call 10", { replyTo: cardId });
    await h.message(maya, "fade 12", { replyTo: cardId });
    await h.message(sam, "fold");
    const from = h.since();
    await h.message(sam, "recap");
    expect(h.said(from)[0]).toMatch(/^recap\n1 basket live, \$11\.97 in, down \$0\.43\n1 closed, down \$0\.90\n/);
  });

  it("leads a card with the calm offer line", async () => {
    h = harness();
    await h.message(maya, "morning");
    await h.message(sam, quote);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.said(0)[0]).toBe("priced that on solana if anyone wants in.");
  });
});

/** A price take on a ticker, read from any message whose text is in `takes`. */
function priceTakes(takes: Record<string, { subject: string; direction?: "up" | "down" }>) {
  return async (window: ChatWindow): Promise<Belief[]> => window.messages.flatMap((m) => {
    const take = takes[m.text];
    return take ? [{
      kind: "price" as const, id: `belief-${m.messageId}`, groupId: window.groupId, memberId: m.memberId, messageIds: [m.messageId],
      quote: m.text, subject: take.subject, ticker: null, assetClass: "equity" as const, direction: take.direction ?? "up",
      horizon: "weeks" as const, confidence: "medium" as const, tell: null, at: m.at,
    }] : [];
  });
}

describe("round 2 fixes", () => {
  it("never puts an unthreaded call or fade on an older card after a take that got no card", async () => {
    h = harness();
    const { offerId } = await card(h);
    // Maya's take is read, but nothing backs it: no card.
    h.readBeliefs.mockImplementation(async (window: ChatWindow) => window.messages.flatMap((m) => m.text === "anthropic ipos this year" ? [{
      kind: "event" as const, id: `belief-${m.messageId}`, groupId: window.groupId, memberId: m.memberId, messageIds: [m.messageId],
      quote: m.text, claim: "anthropic ipos this year", stance: "yes" as const, topics: ["anthropic ipo"], horizon: "months" as const,
      confidence: "medium" as const, tell: null, at: m.at,
    }] : []));
    await h.message(maya, "anthropic ipos this year");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.db.prepare("SELECT count(*) AS count FROM beliefs").get()).toEqual({ count: 2 });
    expect(h.db.prepare("SELECT count(*) AS count FROM offers").get()).toEqual({ count: 1 });

    const from = h.since();
    await h.message(sam, "fade 10");
    await h.message(maya, "call");
    const noCard = `no card for that one. reply to a card to call or fade it.\n${paper}`;
    expect(h.said(from)).toEqual([noCard, noCard]);
    expect(openHoldings(h.db, h.execution)).toEqual([]);
    expect(h.social.fadesForGroup(groupId)).toEqual([]);
    expect(h.storage.offerStatus(offerId)).toBe("open");
  });

  it("reads a newer message before an unthreaded call or fade, and never puts either on the older card for a take there", async () => {
    h = harness();
    const { offerId } = await card(h);
    // Maya's take is being read, and nothing backs it: no card.
    let release!: (beliefs: Belief[]) => void;
    h.readBeliefs.mockImplementationOnce(() => new Promise<Belief[]>((resolve) => { release = resolve; }));
    const from = h.since();
    await h.message(maya, "anthropic ipos this year");
    const receive = (handle: string, text: string) => h!.loop.receive({
      kind: "message", eventId: `event-${text}`, groupId, messageId: text, handle, fallbackName: handleFallback(handle),
      text, media: [], original: true, at: Date.now(), directed: false, directedText: text,
    });
    // Still in its lull: each reads it now, and waits for that read.
    const waiting = [receive(sam, "fade 10"), receive(sam, "call 10")];
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.readBeliefs).toHaveBeenCalledTimes(2);
    expect(h.said(from)).toEqual([]);
    expect(openHoldings(h.db, h.execution)).toEqual([]);
    const take = h.readBeliefs.mock.calls[1]![0].messages.find((m) => m.text === "anthropic ipos this year")!;
    release([{
      kind: "event", id: `belief-${take.messageId}`, groupId, memberId: maya, messageIds: [take.messageId], quote: take.text,
      claim: take.text, stance: "yes", topics: ["anthropic ipo"], horizon: "months", confidence: "medium", tell: null, at: take.at,
    }]);
    await vi.advanceTimersByTimeAsync(5_000);
    await Promise.all(waiting);
    const noCard = `no card for that one. reply to a card to call or fade it.\n${paper}`;
    expect(h.said(from)).toEqual([noCard, noCard]);
    expect(openHoldings(h.db, h.execution)).toEqual([]);
    expect(h.social.fadesForGroup(groupId)).toEqual([]);
    expect(h.storage.offerStatus(offerId)).toBe("open");
  });

  it("never puts an unthreaded call on the older card while a newer take's card is still on its way", async () => {
    h = harness();
    const { offerId } = await card(h);
    const from = h.since();
    await h.message(maya, quote);
    await h.message(sam, "call 10");
    // The refusal is said after maya's card, which was queued first.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.said(from)).toContain(`no card for that one. reply to a card to call or fade it.\n${paper}`);
    expect(h.db.prepare("SELECT outcome FROM chat_calls").all()).toEqual([{ outcome: "expired" }]);
    expect(openHoldings(h.db, h.execution)).toEqual([]);
    expect(h.storage.offerStatus(offerId)).toBe("open");
  });

  it("takes an unthreaded call on the newest card at once when what came after it was chatter", async () => {
    h = harness();
    const { cardId } = await card(h);
    await h.message(sam, "lol");
    await h.message(maya, "call 10");
    expect(openHoldings(h.db, h.execution).map((holding) => [holding.handle, holding.cardId])).toEqual([[maya, cardId]]);
  });

  it("says there's no card to fade when the group has none, once", async () => {
    h = harness();
    const from = h.since();
    const fade = await h.message(maya, "fade 10");
    await h.message(maya, "fade 10", { messageId: fade });
    await h.message(sam, "call");
    expect(h.said(from)).toEqual([`no card to fade.\n${paper}`]);
  });

  it("still takes an unthreaded call on the newest card when no take came after it", async () => {
    h = harness();
    const { cardId } = await card(h);
    await h.message(maya, "call 10");
    expect(openHoldings(h.db, h.execution).map((holding) => [holding.handle, holding.cardId])).toEqual([[maya, cardId]]);
  });

  it("keeps a card its author reaffirms or chats under, and withdraws and forgets one they call a joke", async () => {
    h = harness();
    // The reader drops the take once anything follows it, as it would a walked-back one.
    h.readBeliefs.mockImplementation(async (window: ChatWindow) => {
      const last = window.messages.at(-1);
      return last?.text === quote ? priceTakes({ [quote]: { subject: "NVIDIA" } })({ ...window, messages: [last] }) : [];
    });
    const { offerId, take } = await card(h);
    for (const text of ["still bullish on nvda", "sidelines"]) {
      await h.message(sam, text);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.storage.offerStatus(offerId)).toBe("open");
    }
    expect(h.social.snapshotsForGroup(groupId).map((snap) => snap.beliefId)).toEqual([`belief-${take}`]);

    await h.message(sam, "jk i was kidding");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.storage.offerStatus(offerId)).toBe("ignored");
    expect(h.social.snapshotsForGroup(groupId)).toEqual([]);
  });

  it("logs a price take with an event-only card as that bet, so a spot move never scores it", async () => {
    const recorded = recordedCatalog();
    const market = recorded.forTime(start).events.find((m) => isOpenEvent(m, start) && quoteClaim(m, "yes"))!;
    // A price template's leg: "btc dips to $58k", with no perp beside it.
    const leg = { ...quoteClaim(market, "yes")!, condition: "hit_down" as const, strike: "58000", description: "btc dips to $58k" };
    const instrument = recorded.forTime(start).instruments.find((i) => i.symbol === "BTC")!;
    const catalog: CatalogProvider = {
      forTime: recorded.forTime,
      prepareBelief: async (belief) => () => {
        const basket: Basket = { belief, instrument: null, offeredAt: start, legs: [leg] };
        // The card's words as an event take's: only the stored basket matters here.
        const claim: EventBelief = {
          ...belief, kind: "event", claim: belief.quote, stance: "yes", topics: ["btc"],
        } as unknown as EventBelief;
        return { kind: "offer", basket: { ...basket, instrument }, text: renderOffer({ ...basket, belief: claim }) };
      },
    };
    h = harness(catalog);
    h.readBeliefs.mockImplementation(priceTakes({ "btc dips to 58k": { subject: "Bitcoin", direction: "down" } }));
    await h.message(sam, "btc dips to 58k");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.db.prepare("SELECT count(*) AS count FROM offers").get()).toEqual({ count: 1 });
    expect(h.social.snapshotsForGroup(groupId)).toMatchObject([{
      kind: "event", marketId: market.marketId, stance: "yes", symbol: null, direction: null, entryMarkMicros: null,
      claim: "btc dips to $58k",
    }]);
    // BTC down 12% says nothing until the market resolves.
    const [snap] = h.social.snapshotsForGroup(groupId);
    const mark = h.catalog.forTime(start).perps.find((m) => m.symbol === "BTC")!.mark!;
    expect(evaluateBeliefOutcome(snap!, new Map([["BTC", (mark * 88n) / 100n]]), new Map(), start + 30 * 86_400_000)).toBeNull();
    expect(evaluateBeliefOutcome(snap!, new Map(), new Map([[market.marketId, "yes"]]))).toMatchObject({ scored: true, right: true });
  });

  it("leads every card with the same offer line, a first take on a subject or not", async () => {
    h = harness();
    h.readBeliefs.mockImplementation(priceTakes({
      "aapl to the moon": { subject: "Apple" }, "tsla rips": { subject: "Tesla" }, "tsla dumps now": { subject: "Tesla", direction: "down" },
    }));
    await h.message(sam, "aapl to the moon", { messageId: "1" });
    await vi.advanceTimersByTimeAsync(60_000);
    const tsla = h.since();
    await h.message(sam, "tsla rips", { messageId: "2" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.said(tsla)[0]).toBe("priced that on solana if anyone wants in.");
    // A day on, the tsla card is gone, so the other side can get one.
    vi.setSystemTime(Date.now() + config.offerLifetimeMs);
    const again = h.since();
    await h.message(sam, "tsla dumps now", { messageId: "4" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.said(again)[0]).toBe("priced that on solana if anyone wants in.");
  });
});

describe("round 4 fixes", () => {
  it("never puts a bare call or fade, delivered late, on the older card when a newer take's card posted after it was sent", async () => {
    h = harness();
    const { offerId } = await card(h);
    // Maya's take is read and queued for its card; the bare call and fade are sent now, before that card.
    await h.message(maya, quote);
    const sentAt = Date.now();
    expect(h.db.prepare("SELECT postedAt FROM offers WHERE memberId = ?").get(maya)?.postedAt ?? null).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    const newer = h.db.prepare("SELECT postedAt FROM offers WHERE memberId = ?").get(maya)!;
    expect(Number(newer.postedAt)).toBeGreaterThan(sentAt);

    // Delivered only now, after the newer card: each still resolves to the older card by the chat's order.
    const from = h.since();
    await h.message(sam, "call 10", { at: sentAt });
    await h.message(sam, "fade 10", { at: sentAt });
    const noCard = `no card for that one. reply to a card to call or fade it.\n${paper}`;
    expect(h.said(from)).toEqual([noCard, noCard]);
    expect(openHoldings(h.db, h.execution)).toEqual([]);
    expect(h.social.fadesForGroup(groupId)).toEqual([]);
    expect(h.storage.offerStatus(offerId)).toBe("open");

    // Sent after the newer card, a bare call lands on it.
    await h.message(sam, "call 10");
    const newest = String(h.db.prepare("SELECT messageId FROM offers WHERE memberId = ?").get(maya)!.messageId);
    expect(openHoldings(h.db, h.execution).map((holding) => [holding.handle, holding.cardId])).toEqual([[sam, newest]]);
  });

  it("scores a resolved event basket at its payout on every board once tracking has said it", async () => {
    const recorded = recordedCatalog();
    const market = recorded.forTime(start).events.find((m) => isOpenEvent(m, start) && quoteClaim(m, "yes") && quoteClaim(m, "no"))!;
    const leg = quoteClaim(market, "yes")!;
    const instrument = recorded.forTime(start).instruments.find((i) => i.symbol === "NVDA")!;
    const catalog: CatalogProvider = {
      forTime: recorded.forTime,
      prepareBelief: async (belief) => () => {
        const basket: Basket = { belief, instrument: null, offeredAt: start, legs: [leg] };
        const claim = { ...belief, kind: "event", claim: belief.quote, stance: "yes", topics: ["nvda"] } as unknown as EventBelief;
        return { kind: "offer", basket: { ...basket, instrument }, text: renderOffer({ ...basket, belief: claim }) };
      },
    };
    h = harness(catalog);
    const { cardId } = await card(h);
    await h.message(sam, "call 5", { replyTo: cardId });
    await h.message(maya, "fade 5", { replyTo: cardId });
    const opened = h.db.prepare("SELECT confirmation_id, handle, amount_micros FROM paper_executions WHERE kind = 'basket' ORDER BY confirmation_id")
      .all().map((row) => ({ id: Number(row.confirmation_id), handle: String(row.handle), spent: BigInt(row.amount_micros as number) }));
    expect(opened.map((row) => row.handle)).toEqual([sam, maya]);
    const read = () => readGroupState({
      db: h!.db, groupId, members: h!.members, catalog: h!.catalog.forTime(Date.now()), now: Date.now(), execution: h!.execution,
    });
    const before = read();

    // Tracking says the market resolved yes: sam's leg won, maya's lost.
    h.db.exec(`
      CREATE TABLE IF NOT EXISTS basket_resolutions (
        confirmation_id INTEGER NOT NULL, market_id TEXT NOT NULL, won INTEGER NOT NULL CHECK (won IN (0, 1)),
        said_at INTEGER NOT NULL, PRIMARY KEY (confirmation_id, market_id)
      ) STRICT;
    `);
    const said = h.db.prepare("INSERT INTO basket_resolutions (confirmation_id, market_id, won, said_at) VALUES (?, ?, ?, ?)");
    said.run(opened[0]!.id, market.marketId, 1, Date.now());
    said.run(opened[1]!.id, market.marketId, 0, Date.now());

    const state = read();
    const pnl = new Map(state.trades.map((trade) => [trade.handle, trade.currentOrProceedsMicros - trade.spentMicros]));
    const held = new Map(state.openHoldings.map((position) => [position.handle, position.legs[0]!]));
    const samLeg = held.get(sam)!;
    const mayaLeg = held.get(maya)!;
    if (samLeg.kind !== "event" || mayaLeg.kind !== "event") throw new Error("Both hold the event leg");
    expect([samLeg.outcome, mayaLeg.outcome]).toEqual(["yes", "no"]);
    // The yes leg pays its payout per contract; the no leg nothing.
    const won = samLeg.contractsMicro * config.event.payoutPerContract / config.event.contractScale;
    expect(pnl.get(sam)).toBe(won - opened[0]!.spent);
    expect(pnl.get(maya)).toBe(-opened[1]!.spent);
    expect(pnl.get(sam)).toBeGreaterThan(0n);
    // Before tracking said it, the same baskets were valued at the mid, not at the payout.
    expect(before.trades.map((trade) => trade.currentOrProceedsMicros)).not.toEqual(state.trades.map((trade) => trade.currentOrProceedsMicros));

    const from = h.since();
    await h.message(sam, "board");
    await h.message(maya, "bags");
    const [board, bags] = h.said(from);
    // sam's $5 yes leg paid $9.13; maya's $5 no leg nothing.
    expect(pnl.get(sam)).toBe(4_130_000n);
    expect(board).toBe("leaderboard\nsam +$4.13, 100% right\nmaya -$5\nhttps://bluff.example/g/group-1");
    // Settled, both baskets are closed at their payout everywhere, and there's nothing left to fold.
    expect(state.openHoldings.map((position) => position.settled)).toEqual([true, true]);
    expect(state.trades.map((trade) => trade.closed)).toEqual([true, true]);
    expect(bags).toMatch(/^maya\. 0 open, 1 closed\. \$5 in, down \$5\.\n.* \(closed\)\n/);
    expect(state.rivalries.every((rivalry) => rivalry.settled)).toBe(true);
    const more = h.since();
    await h.message(sam, "recap");
    await h.message(sam, "fold");
    const [recap, fold] = h.said(more);
    expect(recap).toBe("recap\n2 closed, down $0.87\ntop: sam +$4.13\nbottom: maya -$5");
    expect(fold).toBe(`nothing open to fold.\n${paper}`);
  });
});

describe("round 5 fixes", () => {
  it("withdraws a card its author walks back in a reply to it, even when the reader still returns the take", async () => {
    h = harness();
    // The default reader returns sam's take from its message in every window, as the real one did.
    const { offerId, cardId } = await card(h);
    await h.message(sam, "actually nvm, take that off, i changed my mind", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readBeliefs.mock.results.at(-1)?.type).toBe("return");
    expect(h.storage.offerStatus(offerId)).toBe("ignored");
    expect(h.social.snapshotsForGroup(groupId)).toEqual([]);
    const from = h.since();
    await h.message(maya, "call 10", { replyTo: cardId });
    expect(h.said(from)).toEqual([`that one's gone.\n${paper}`]);
    expect(openHoldings(h.db, h.execution)).toEqual([]);
  });

  it("withdraws on an unthreaded walk-back the reader missed, and never on someone else's nvm or a reaffirmation", async () => {
    h = harness();
    const { offerId, cardId } = await card(h);
    await h.message(maya, "nvm", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.storage.offerStatus(offerId)).toBe("open");

    await h.message(sam, "scratch that");
    await h.message(sam, quote);
    await vi.advanceTimersByTimeAsync(60_000);
    // Said again after the walk-back, the take stands.
    expect(h.storage.offerStatus(offerId)).toBe("open");

    await h.loop.stop();
    h.db.close();
    h = harness();
    const second = await card(h);
    await h.message(sam, "scratch that");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.storage.offerStatus(second.offerId)).toBe("ignored");
  });

  it("never withdraws a called card", async () => {
    h = harness();
    const { offerId, cardId } = await card(h);
    await h.message(maya, "call 10", { replyTo: cardId });
    await h.message(sam, "nvm take that off", { replyTo: cardId });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.storage.offerStatus(offerId)).toBe("called");
    expect(openHoldings(h.db, h.execution).map((holding) => holding.handle)).toEqual([maya]);
  });

  it("refreshes event orderbooks before quoting a fade on a live-crawled card", async () => {
    const base = recordedCatalog();
    const refreshMarkets = vi.fn(async (marketIds: readonly string[]) => {
      const now = Date.now();
      const quoted = base.forTime(now);
      return new Map(marketIds.flatMap((id) => {
        const market = quoted.events.find((candidate) => candidate.marketId === id);
        return market ? [[id, { market, asOf: now }] as const] : [];
      }));
    });
    const sparseCatalog: CatalogProvider = {
      // Simulate a live crawl snapshot whose cached event markets have empty orderbooks until refreshed.
      forTime: (at) => {
        const snap = base.forTime(at);
        return { ...snap, events: snap.events.map((event) => ({ ...event, yesAsks: [], noAsks: [] })) };
      },
      prepareBelief: async (belief, _readMarkets) => {
        const snap = base.forTime(Date.now());
        return (history, at) => decideOffer(belief, history, { ...snap, asOf: at }, at);
      },
      refreshMarkets,
    };
    h = harness(sparseCatalog);
    const { cardId } = await card(h);
    await h.message(sam, "call 20", { replyTo: cardId });
    const from = h.since();
    await h.message(maya, "fade 20", { replyTo: cardId });
    const [reply] = h.said(from);
    expect(refreshMarkets).toHaveBeenCalledTimes(1);
    expect(reply).toMatch(/^filled\. short nvda \$[\d.]+, no on nvda /);
    expect(reply).toContain("maya faded it");
  });
});
