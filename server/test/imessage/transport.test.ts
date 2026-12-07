import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Belief } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { ChatSendError } from "../../src/bot/transport.ts";
import type { InboundEvent } from "../../src/bot/transport.ts";
import { lines } from "../../src/bot/voice.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import { MessagesDevClient } from "../../src/imessage/client.ts";
import { envelope, parseEvent } from "../../src/imessage/events.ts";
import type { ParsedEvent } from "../../src/imessage/events.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";
import { createIMessageTransport, deliveryTimeoutMs, tapbackFor } from "../../src/imessage/transport.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const line = "+15551234567";
const chatId = "cht_group1";
const directChat = "cht_direct1";
const sam = "+15550100001";
const maya = "+15550100002";
const appleId = "jo.lee@example.com";
const quote = "lol jensen's cooking again, i'm not selling";
const delivery = (name: string) => envelope.parse(JSON.parse(readFileSync(new URL(`../fixtures/imessage/${name}.json`, import.meta.url), "utf8")));
const sentId = (n: number) => `msg_sent${n}`;
const sentGuid = (n: number) => `SENT-GUID-${n}`;

let db: DatabaseSync;
let requests: { method: string; path: string; body: Record<string, unknown> | undefined; at: number }[];
/** Bluff's sends whose message.sent is held back, by outbox item. */
let held: Map<string, () => void>;
let hold: ((body: Record<string, unknown>) => boolean) | undefined;
let failMessage: ((body: Record<string, unknown>) => Response | Error | undefined) | undefined;
let outboxStatus: string;
let stop: (() => Promise<void>) | undefined;

function harness({ setupUrl }: { setupUrl?: string } = {}) {
  vi.stubEnv("MESSAGES_DEV_API_KEY", "sk_test_not_a_real_key");
  db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const imessage = new IMessageStorage(db);
  const storage = new BotStorage(db);
  const members = new ChatMembers(db, wallets, new ChatIdentities(db));
  for (const handle of [sam, maya]) {
    wallets.saveMember({ handle, privyUserId: `privy-${handle}`, walletId: `wallet-${handle}`, address: "11111111111111111111111111111111" }, start);
    wallets.setSigner(handle, "active", start);
  }
  let sends = 0;
  let others = 0;
  // The webhook's two steps once a delivery is verified: store it, then wake waiting sends.
  const accept = (parsed: ParsedEvent) => {
    if (imessage.acceptEvent(parsed)) messagesDev.delivered();
  };
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace("https://api.messages.dev/v1", "");
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    requests.push({ method: init?.method ?? "GET", path, body, at: Date.now() - start });
    if (path.startsWith("/chats?")) return Response.json({ data: [{ id: chatId, is_group: true }, { id: directChat, is_group: false }] });
    if (path.startsWith("/outbox?")) return Response.json({ id: "obx_x", status: outboxStatus });
    if (path !== "/messages") return Response.json({ id: `obx_other${++others}`, status: "pending" }, { status: 201 });
    const failure = failMessage?.(body!);
    if (failure instanceof Error) throw failure;
    if (failure) return failure;
    const n = ++sends;
    const outboxId = `obx_${n}`;
    const sent = () => accept({ eventId: sentId(n), message: {
      messageId: sentId(n), guid: sentGuid(n), chatId: String(body!.to), fromMe: true, outboxId, sentAt: Date.now(),
    } });
    if (hold?.(body!)) held.set(outboxId, sent);
    else sent();
    return Response.json({ id: outboxId, status: "pending" }, { status: 201 });
  });
  const messagesDev = createIMessageTransport(new MessagesDevClient(imessage, line, fetchMock), imessage);
  const readBeliefs = vi.fn(async (window: ChatWindow): Promise<Belief[]> => {
    const source = window.messages.find((message) => message.text === quote);
    return source ? [{
      kind: "price", id: `belief-${source.messageId}`, groupId: window.groupId, memberId: source.memberId,
      messageIds: [source.messageId], quote, subject: "NVIDIA", ticker: null, assetClass: "equity", direction: "up",
      horizon: "weeks", confidence: "medium", tell: null, at: source.at,
    }] : [];
  });
  const loop = createChatLoop({
    transport: messagesDev.transport, storage, members, identities: new ChatIdentities(db), wallets, executor: new PaperExecutor(db),
    catalog: recordedCatalog(), readBeliefs, readMarkets: async () => [], setupUrl, logger: { info: () => {}, warn: () => {} }, random: () => 0,
  });
  stop = () => loop.stop();

  /** A delivery from the docs' examples with these fields, through the webhook's storage and the transport's mapping. */
  async function inbound(name: string, data: object): Promise<InboundEvent | undefined> {
    const example = delivery(name);
    const parsed = parseEvent({ ...example, data: { ...example.data, chat_id: chatId, ...data } });
    if (!parsed) return undefined;
    accept(parsed);
    return parsed.event && messagesDev.inbound(parsed.event, parsed.eventId);
  }
  async function receive(name: string, data: object): Promise<void> {
    const event = await inbound(name, data);
    if (event) await loop.receive(event);
  }
  const say = (id: string, sender: string, text: string, extra: object = {}) =>
    receive("message.received", { id, guid: `GUID-${id}`, sender, text, sent_at: Date.now(), ...extra });
  return { messagesDev, loop, storage, imessage, fetchMock, inbound, receive, say };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  requests = [];
  held = new Map();
  hold = undefined;
  failMessage = undefined;
  outboxStatus = "claimed";
});

afterEach(async () => {
  await stop?.();
  db.close();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const messageSends = () => requests.filter(({ path }) => path === "/messages");
const isCard = (body: Record<string, unknown>) => /\ncall \d+(?: · [a-z 0-9]+)*$/.test(String(body.text));

/** Sam's take, then the dare, the line and the card. Resolves to the card's msg_ ID. */
async function card(h: ReturnType<typeof harness>): Promise<string> {
  await h.say("msg_take", sam, quote);
  await vi.advanceTimersByTimeAsync(60_000);
  const posted = h.storage.newestCard("imessage", chatId, { messageId: "msg_later", at: Date.now() + 1 });
  if (!posted) throw new Error("No card");
  return posted.messageId;
}

describe("iMessage through messages.dev", () => {
  it("types first, then posts the dare, the line, and the card as a thread reply on the take", async () => {
    const h = harness();
    await card(h);
    expect(requests.filter(({ path }) => !path.startsWith("/chats")).map(({ path, at }) => [path, at])).toEqual([
      ["/typing", 47_000],
      ["/typing", 52_000],
      ["/messages", 55_000],
      ["/typing", 55_000],
      ["/messages", 56_000],
      ["/typing", 56_000],
      ["/messages", 57_000],
    ]);
    expect(requests.filter(({ path }) => path.startsWith("/chats"))).toHaveLength(1);
    const cardSend = messageSends()[2]!.body!;
    expect(cardSend).toMatchObject({ from: line, to: chatId, reply_to: "msg_take" });
    expect(cardSend.text).toMatch(/^lol jensen's cooking again, i'm not selling\n[\s\S]+\ncall 20 · drop event$/);
    expect(requests.find(({ path }) => path === "/typing")!.body).toEqual({ from: line, to: chatId, state: "on" });
  });

  it("answers a 👍 on the card: the card's send resolves through message.sent, and the reaction's message_id matches it", async () => {
    const h = harness();
    hold = isCard;
    await h.say("msg_take", sam, quote);
    await vi.advanceTimersByTimeAsync(60_000);
    // The card was posted, but messages.dev hasn't said what it became: no card to call yet.
    expect(messageSends()).toHaveLength(3);
    expect(h.storage.newestCard("imessage", chatId, { messageId: "msg_later", at: Date.now() + 1 })).toBeUndefined();
    const [outboxId, deliver] = [...held.entries()][0]!;
    expect(outboxId).toBe("obx_3");
    deliver();
    await vi.advanceTimersByTimeAsync(0);
    const posted = h.storage.newestCard("imessage", chatId, { messageId: "msg_later", at: Date.now() + 1 });
    expect(posted?.messageId).toBe(sentId(3));

    await h.receive("reaction.added", { id: "rxn_maya1", message_id: sentId(3), type: "like", sender: maya, sent_at: Date.now() });
    await vi.advanceTimersByTimeAsync(10_000);
    // The 👍 lands on the card: Bluff asks how much there, and buys nothing.
    expect(requests.filter(({ path }) => path === "/reactions")).toEqual([]);
    expect(messageSends().at(-1)!.body).toMatchObject({
      to: chatId, reply_to: sentId(3), text: "how much? say call 20. min $5.16.\npaper mode. no real money moves.",
    });
    expect(db.prepare("SELECT handle, outcome FROM chat_calls").all()).toEqual([{ handle: maya, outcome: "no_amount" }]);
  });

  it("resolves a reply to the card by its GUID to the same card", async () => {
    const h = harness();
    const cardId = await card(h);
    const reply = await h.inbound("message.received", {
      id: "msg_tail", guid: "GUID-tail", sender: maya, text: "call 10", reply_to_guid: sentGuid(3), sent_at: Date.now(),
    });
    expect(reply).toMatchObject({ kind: "message", replyTo: cardId, directed: true, original: true });
    await h.loop.receive(reply!);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(db.prepare("SELECT handle, outcome FROM chat_calls").all()).toEqual([{ handle: maya, outcome: "done" }]);
    // 👀 on the call goes out as a 👍 tapback; what it bought answers it, with the paper label.
    expect(requests.filter(({ path }) => path === "/reactions").map(({ body }) => body))
      .toEqual([{ from: line, to: chatId, message_id: "msg_tail", type: "like" }]);
    expect(messageSends().at(-1)!.body).toMatchObject({
      reply_to: "msg_tail", text: "filled. long nvda $4.92, yes on nvda hits $176 by dec 31 $5. $0.08 stays in your wallet.\npaper mode. no real money moves.",
    });
    // A reply to a message the line never saw keeps its GUID and matches no card.
    expect(await h.inbound("message.received", { id: "msg_old", guid: "GUID-old", sender: maya, text: "call", reply_to_guid: "UNSEEN", sent_at: Date.now() }))
      .toMatchObject({ replyTo: "UNSEEN", directed: false });
  });

  it("handles a redelivered message or reaction once", async () => {
    const h = harness();
    await card(h);
    const tail = { id: "msg_tail", guid: "GUID-tail", sender: maya, text: "call 10", reply_to_guid: sentGuid(3), sent_at: Date.now() };
    expect(await h.inbound("message.received", tail)).toBeDefined();
    // Redelivered: a new delivery ID, the same msg_ ID.
    expect(h.imessage.acceptEvent(parseEvent({ ...delivery("message.received"), delivery_id: "dlv_again", data: { ...delivery("message.received").data, chat_id: chatId, ...tail } })!)).toBe(false);
    const thumbs = parseEvent({ ...delivery("reaction.added"), data: { ...delivery("reaction.added").data, chat_id: chatId, id: "rxn_1", message_id: sentId(3), type: "like" } })!;
    expect(h.imessage.acceptEvent(thumbs)).toBe(true);
    expect(h.imessage.acceptEvent({ ...thumbs })).toBe(false);
  });

  it("never retries a card send that never resolves, and keeps its offer as ambiguous", async () => {
    const h = harness();
    hold = isCard;
    await h.say("msg_take", sam, quote);
    await vi.advanceTimersByTimeAsync(60_000 + deliveryTimeoutMs);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(messageSends()).toHaveLength(3);
    // One outbox check after the wait, which said it may still go.
    expect(requests.filter(({ path }) => path.startsWith("/outbox?"))).toEqual([expect.objectContaining({ path: "/outbox?id=obx_3" })]);
    expect(db.prepare("SELECT messageId FROM offers").all()).toEqual([{ messageId: null }]);
    // Its message.sent arriving later changes nothing.
    held.get("obx_3")!();
    expect(h.storage.newestCard("imessage", chatId, { messageId: "msg_later", at: Date.now() + 1 })).toBeUndefined();
  });

  it("releases a card's offer when its outbox item failed", async () => {
    const h = harness();
    hold = isCard;
    outboxStatus = "failed";
    await h.say("msg_take", sam, quote);
    await vi.advanceTimersByTimeAsync(60_000 + deliveryTimeoutMs + 1_000);
    expect(messageSends()).toHaveLength(3);
    expect(db.prepare("SELECT count(*) AS count FROM offers").get()).toEqual({ count: 0 });
  });

  it("sends a private message 1:1 from Bluff's line, never in the group, and waits for it to go", async () => {
    const h = harness();
    await h.messagesDev.transport.direct!(appleId, "https://bluff.example/setup?t=AAAAAAAAAAAAAAAAAAAAAA");
    expect(messageSends().map(({ body }) => body)).toEqual([{ from: line, to: appleId, text: "https://bluff.example/setup?t=AAAAAAAAAAAAAAAAAAAAAA" }]);
    const direct = async (text: string) => {
      const sent = h.messagesDev.transport.direct!(appleId, text).then(() => undefined, (error: unknown) => error);
      // The line spaces its messages a second apart.
      await vi.advanceTimersByTimeAsync(1_000);
      return sent;
    };
    failMessage = () => new TypeError("socket hang up");
    expect(await direct("x")).toMatchObject({ name: "ChatSendError", ambiguous: true, contactFirst: false });
    failMessage = () => Response.json({ error: { type: "invalid_request_error", code: "contact_has_not_messaged", param: "to" } }, { status: 403 });
    expect(await direct("x")).toMatchObject({ ambiguous: false, contactFirst: true });
  });

  it("answers an Apple ID who has never texted the line in the group, to their call, and never retries the private send", async () => {
    const h = harness({ setupUrl: "https://bluff.example/setup" });
    await card(h);
    failMessage = (body) => body.to === appleId
      ? Response.json({ error: { type: "invalid_request_error", code: "contact_has_not_messaged" } }, { status: 403 })
      : undefined;
    await h.say("msg_jo", appleId, "call", { reply_to_guid: sentGuid(3) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(messageSends().filter(({ body }) => body!.to === appleId)).toHaveLength(1);
    expect(messageSends().at(-1)!.body).toEqual({
      from: line, to: chatId, reply_to: "msg_jo", text: `${lines.textFirst}\npaper mode. no real money moves.`,
    });
  });

  it("maps 👀 to a 👍 tapback and fails loudly for an emoji with no tapback", async () => {
    const h = harness();
    // Every emoji the loop and the bill flow react with.
    expect(["👀", "👍"].map(tapbackFor)).toEqual(["like", "like"]);
    expect(() => tapbackFor("🔥")).toThrow("No iMessage tapback for 🔥");
    await expect(h.messagesDev.transport.react(chatId, "msg_x", "🔥")).rejects.toThrow();
    await h.messagesDev.transport.react(chatId, "msg_x", "❤️");
    expect(requests.map(({ body }) => body)).toEqual([{ from: line, to: chatId, message_id: "msg_x", type: "love" }]);
  });

  it("maps tapbacks and removals, looks a 1:1 chat up once as a DM, and only takes typed text as a command", async () => {
    const h = harness();
    const reaction = (data: object) => h.inbound("reaction.added", { message_id: "msg_card", ...data });
    expect(await reaction({ id: "rxn_a", type: "like" })).toMatchObject({ kind: "reaction", emoji: "👍", added: true, fallbackName: "…6543" });
    expect(await reaction({ id: "rxn_b", type: "emphasize" })).toMatchObject({ emoji: "‼️" });
    expect(await reaction({ id: "rxn_c", type: "spin" })).toBeUndefined();
    expect(await reaction({ id: "rxn_d", type: "like", is_from_me: true })).toBeUndefined();
    expect(await h.inbound("reaction.removed", { id: "rxn_a", message_id: "msg_card", type: "like" }))
      .toMatchObject({ kind: "reaction", emoji: "👍", added: false, eventId: "rxn_a:removed" });
    // A reaction naming its message by GUID resolves to the msg_ ID.
    await h.inbound("message.received", { id: "msg_seen", guid: "GUID-seen" });
    expect(await reaction({ id: "rxn_e", message_id: "GUID-seen", type: "like" })).toMatchObject({ messageId: "msg_seen" });
    // Bluff's own message is recorded, never handed to the loop.
    expect(await h.inbound("message.sent", { id: "msg_own", guid: "GUID-own", outbox_id: "obx_own" })).toBeUndefined();

    // One lookup per chat, kept: the group's above, the 1:1 chat's here.
    const lookups = () => requests.filter(({ path }) => path.startsWith("/chats")).length;
    expect(lookups()).toBe(1);
    // A 1:1 chat is the member's DM, under its private scope, never a group.
    const dm = { groupId: `dm:imessage:${directChat}`, chatKind: "dm", directed: true };
    expect(await h.inbound("message.received", { id: "msg_dm", chat_id: directChat })).toMatchObject(dm);
    expect(await h.inbound("message.received", { id: "msg_dm2", chat_id: directChat })).toMatchObject(dm);
    expect(lookups()).toBe(2);

    const message = (id: string, data: object) => h.inbound("message.received", { id, text: "call", ...data });
    expect(await message("msg_1", {})).toMatchObject({ text: "call", original: true, directed: false });
    expect(await message("msg_2", { attachments: [{ filename: "p.jpg", mime_type: "image/jpeg", size: 1, url: "https://storage.example/p.jpg" }] }))
      .toMatchObject({ text: "call", original: false, media: [{ url: "https://storage.example/p.jpg", mimeType: "image/jpeg" }] });
    expect(await message("msg_3", { text: "call\n20" })).toMatchObject({ text: "call\n20", original: true });
    expect(await message("msg_4", { text: null, is_audio_message: true, attachments: [{ filename: "a.caf", mime_type: "audio/x-caf", size: 1, url: null }] }))
      .toMatchObject({ text: "", original: false, media: [] });
    expect(await message("msg_5", { text: "bluff what do you think" })).toMatchObject({ directed: true });
    expect(await message("msg_6", { text: "@focal why is nvda moving?" })).toMatchObject({ directed: true });
    expect(await message("msg_7", { text: "focal board" })).toMatchObject({ directed: true });
  });

  it("runs a 1:1 chat as the member's DM: its card goes to that chat, and a 👍 then an amount back it", async () => {
    const h = harness();
    await h.say("msg_dm_take", sam, quote, { chat_id: directChat });
    await vi.advanceTimersByTimeAsync(5_000);
    // Answered at once, in the 1:1 chat, as a reply to the take: the card alone.
    const [sent] = messageSends();
    expect(messageSends()).toHaveLength(1);
    expect(sent!.body).toMatchObject({ to: directChat, reply_to: "msg_dm_take" });
    expect(String(sent!.body!.text)).toMatch(/\ninvest 20 · drop event$/);
    const scope = `dm:imessage:${directChat}`;
    const card = h.storage.newestCard("imessage", scope, { messageId: "msg_later", at: Date.now() + 1 })!;
    expect(card).toBeDefined();
    expect(h.storage.newestCard("imessage", chatId, { messageId: "msg_later", at: Date.now() + 1 })).toBeUndefined();

    const tapback = await h.inbound("reaction.added", { id: "rxn_dm", chat_id: directChat, sender: sam, message_id: card.messageId, type: "like" });
    expect(tapback).toMatchObject({ kind: "reaction", groupId: scope, chatKind: "dm", emoji: "👍", messageId: card.messageId });
    await h.loop.receive(tapback!);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(String(messageSends().at(-1)!.body!.text)).toMatch(/^how much\? say invest 20\. min \$5\.16\./);

    await h.say("msg_dm_call", sam, "20", { chat_id: directChat });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(db.prepare("SELECT handle, ref, amount_micros FROM money_confirmations").all())
      .toEqual([{ handle: sam, ref: card.offerId, amount_micros: 20_000_000 }]);
    expect(String(messageSends().at(-1)!.body!.text)).toMatch(/^filled\. /);
    expect(messageSends().every(({ body }) => body!.to === directChat)).toBe(true);
  });

  it("throws ChatSendError for a refused group send, and the loop gets no message ID", async () => {
    const h = harness();
    failMessage = () => Response.json({ error: { code: "chat_not_found" } }, { status: 404 });
    await expect(h.messagesDev.transport.send(chatId, "hi", {}, new AbortController().signal)).rejects.toEqual(new ChatSendError(false));
  });
});
