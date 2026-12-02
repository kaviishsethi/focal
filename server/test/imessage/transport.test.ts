import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Belief } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { createChatLoop } from "../../src/bot/loop.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import { envelope, parseEvent } from "../../src/imessage/events.ts";
import { LinqClient } from "../../src/imessage/linq.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";
import { createLinqTransport } from "../../src/imessage/transport.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const line = "+12025551234";
const chatId = "8f392755-6865-4b18-880a-227f9d8b458f";
const sam = "+14155550001";
const takeId = "11111111-1111-4111-8111-111111111111";
const quote = "lol jensen's cooking again, i'm not selling";
const fixture = (name: string) => envelope.parse(JSON.parse(readFileSync(new URL(`../fixtures/linq/${name}.json`, import.meta.url), "utf8")));
const sentId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let db: DatabaseSync;
let requests: { method: string; path: string; body: unknown; at: number }[];
let failMessage: ((body: { message: { parts: { value?: string }[] } }) => boolean) | undefined;
let stop: (() => Promise<void>) | undefined;

function harness() {
  vi.stubEnv("LINQ_API_TOKEN", "test-token");
  db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const imessage = new IMessageStorage(db);
  const storage = new BotStorage(db);
  const members = new ChatMembers(db, wallets);
  let next = 1;
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).replace("https://api.linqapp.com/api/partner/v3", "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method: init?.method ?? "GET", path, body, at: Date.now() - start });
    if (path.endsWith("/typing")) return new Response(null, { status: 204 });
    if (path.endsWith("/reactions")) return Response.json({ status: "accepted" }, { status: 202 });
    if (failMessage?.(body)) throw new TypeError("socket hang up");
    if (path === "/chats") return Response.json({ chat: { id: "9f392755-6865-4b18-880a-227f9d8b4590", message: { id: sentId(next++) } } }, { status: 201 });
    return Response.json({ chat_id: chatId, message: { id: sentId(next++) } }, { status: 202 });
  });
  const linq = createLinqTransport(new LinqClient(imessage, fetchMock), line, (group) => members.handles(group));
  const readBeliefs = vi.fn(async (window: ChatWindow): Promise<Belief[]> => {
    const source = window.messages.find((message) => message.text === quote);
    return source ? [{
      kind: "price", id: `belief-${source.messageId}`, groupId: window.groupId, memberId: source.memberId,
      messageIds: [source.messageId], quote, subject: "NVIDIA", ticker: null, assetClass: "equity", direction: "up",
      horizon: "weeks", confidence: "medium", tell: null, at: source.at,
    }] : [];
  });
  const loop = createChatLoop({
    transport: linq.transport, storage, members, identities: new ChatIdentities(db), wallets, executor: new PaperExecutor(db), catalog: recordedCatalog(),
    readBeliefs, readMarkets: async () => [], logger: { info: () => {}, warn: () => {} }, random: () => 0,
  });
  stop = () => loop.stop();
  return { linq, loop, storage };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  requests = [];
  failMessage = undefined;
});

afterEach(async () => {
  await stop?.();
  db.close();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const messageSends = () => requests.filter(({ path }) => path.endsWith("/messages"));

describe("iMessage through Linq", () => {
  async function take(h: ReturnType<typeof harness>) {
    const event = { ...fixture("message.received"), event_id: "2915e81c-5068-4796-ace2-21d2c94ad298" };
    const parsed = parseEvent({
      ...event,
      data: { ...event.data, id: takeId, chat: { id: chatId, is_group: true }, sender_handle: { handle: sam }, parts: [{ type: "text", value: quote }],
        sent_at: new Date(start).toISOString() },
    })!;
    await h.loop.receive(h.linq.inbound(parsed.event, event.event_id)!);
  }

  it("types first, then posts the dare, the line, and the card as a thread reply on the take", async () => {
    const h = harness();
    await take(h);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests.map(({ method, path, at }) => [method, path.replace(chatId, "chat"), at])).toEqual([
      ["POST", "/chats/chat/typing", 47_000],
      ["POST", "/chats/chat/messages", 55_000],
      ["POST", "/chats/chat/typing", 55_000],
      ["POST", "/chats/chat/messages", 56_000],
      ["POST", "/chats/chat/typing", 56_000],
      ["POST", "/chats/chat/messages", 57_000],
    ]);
    const card = messageSends()[2]!.body as { message: { parts: { type: string; value: string }[]; reply_to: unknown } };
    expect(card.message.reply_to).toEqual({ message_id: takeId });
    expect(card.message.parts).toEqual([{ type: "text", value: expect.stringMatching(/^lol jensen's cooking again, i'm not selling\n[\s\S]+\ncall\?$/) }]);
    expect(h.storage.newestCard("imessage", chatId, { messageId: "call", at: Date.now() + 1 })).toMatchObject({ messageId: sentId(3) });
  });

  it("sends a private message to a handle in a new 1:1 chat from Bluff's line, never in the group", async () => {
    const h = harness();
    await h.linq.transport.direct!("maya.lee@example.com", "https://bluff.example/setup?t=AAAAAAAAAAAAAAAAAAAAAA");
    expect(requests).toEqual([{
      method: "POST", path: "/chats", at: 0,
      body: { from: line, to: ["maya.lee@example.com"], message: { parts: [{ type: "text", value: "https://bluff.example/setup?t=AAAAAAAAAAAAAAAAAAAAAA" }] } },
    }]);
    failMessage = () => true;
    await expect(h.linq.transport.direct!("maya.lee@example.com", "x")).rejects.toMatchObject({ name: "ChatSendError", ambiguous: true });
  });

  it("never retries an ambiguous card send, and keeps its offer", async () => {
    const h = harness();
    failMessage = (body) => body.message.parts[0]?.value?.endsWith("\ncall?") === true;
    await take(h);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(messageSends()).toHaveLength(3);
    expect(db.prepare("SELECT messageId FROM offers").all()).toEqual([{ messageId: null }]);
  });

  it("maps tapbacks and emoji reactions, skips Bluff's own and one-to-one chats, and tracks members", () => {
    const h = harness();
    const reaction = fixture("reaction.added");
    const map = (data: object) => h.linq.inbound(parseEvent({ ...reaction, data: { ...reaction.data, ...data } })!.event, "event-1");
    expect(map({ reaction_type: "like" })).toMatchObject({ kind: "reaction", emoji: "👍", added: true, fallbackName: "…9876" });
    expect(map({ reaction_type: "custom", custom_emoji: "👍🏽" })).toMatchObject({ emoji: "👍🏽" });
    expect(map({ reaction_type: "sticker" })).toBeUndefined();
    expect(map({ reaction_type: "like", is_from_me: true })).toBeUndefined();

    const direct = fixture("message.received");
    expect(h.linq.inbound(parseEvent(direct)!.event, "event-2")).toBeUndefined();

    // Only a text-only message with Linq's sent time can be a command; the rest is chatter.
    const received = fixture("message.received");
    const message = (data: object) => h.linq.inbound(parseEvent({
      ...received, data: { ...received.data, chat: { id: chatId, is_group: true }, ...data },
    })!.event, "event-4");
    const photo = { type: "media", id: "f1", url: "https://cdn.example/p.jpg", filename: "p.jpg", mime_type: "image/jpeg", size_bytes: 1 };
    expect(message({ parts: [{ type: "text", value: "call" }] })).toMatchObject({ text: "call", original: true });
    expect(message({ parts: [{ type: "text", value: "call" }, photo] })).toMatchObject({ text: "call", original: false });
    expect(message({ parts: [{ type: "text", value: "call" }, { type: "text", value: "20" }] }))
      .toMatchObject({ text: "call\n20", original: true });
    expect(message({ parts: [{ type: "text", value: "call" }], sent_at: null })).toMatchObject({ original: false });

    const added = fixture("participant.added");
    expect(h.linq.inbound(parseEvent(added)!.event, "event-3")).toMatchObject({ kind: "membership", joined: true });
  });
});
