import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedEvent } from "../../src/imessage/events.ts";
import { LinqClient, LinqError } from "../../src/imessage/linq.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";

const origin = "https://api.linqapp.com/api/partner/v3";
const chatId = "550e8400-e29b-41d4-a716-446655440000";
const messageId = "69a37c7d-af4f-4b5e-af42-e28e98ce873a";
const replyId = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
const chat = { chatId, from: "+12223334444", to: ["+15556667777", "+18889990000"] };
const returnedMessage = { chat_id: chatId, message: { id: messageId } };
const queued = { status: "accepted", trace_id: "trace_abc123def456" };
const text = "Great point!";
const url = "https://example.com/photo.jpg";
const messagePath = `/chats/${chatId}/messages`;
const typingPath = `/chats/${chatId}/typing`;
const reactionPath = `/messages/${messageId}/reactions`;

let db: DatabaseSync;
let storage: IMessageStorage;
let client: LinqClient;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("LINQ_API_TOKEN", "test-token");
  db = new DatabaseSync(":memory:");
  storage = new IMessageStorage(db);
  fetchMock.mockReset();
  client = new LinqClient(storage, fetchMock);
});

afterEach(() => {
  db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Linq API v3 request shapes", () => {
  const cases: {
    name: string; run: () => Promise<unknown>; method: string; path: string;
    body?: object; response?: object; status: number; result?: unknown;
  }[] = [
    {
      name: "send text", run: () => client.sendText(chat, text), method: "POST", path: messagePath,
      body: { message: { parts: [{ type: "text", value: text }] } },
      response: returnedMessage, status: 202, result: { chatId, messageId },
    },
    {
      name: "send a thread reply", run: () => client.sendText(chat, text, { messageId: replyId, partIndex: 0 }),
      method: "POST", path: messagePath, status: 202, response: returnedMessage, result: { chatId, messageId },
      body: { message: { parts: [{ type: "text", value: text }], reply_to: { message_id: replyId, part_index: 0 } } },
    },
    {
      name: "send media", run: () => client.sendMedia(chat, url), method: "POST", path: messagePath,
      body: { message: { parts: [{ type: "media", url }] } },
      response: returnedMessage, status: 202, result: { chatId, messageId },
    },
    {
      name: "send a standalone link", run: () => client.sendLink(chat, url), method: "POST", path: messagePath,
      body: { message: { parts: [{ type: "link", value: url }] } },
      response: returnedMessage, status: 202, result: { chatId, messageId },
    },
    {
      name: "add a tapback", run: () => client.addReaction(messageId, { type: "love" }),
      method: "POST", path: reactionPath, body: { operation: "add", type: "love" },
      response: queued, status: 202, result: queued,
    },
    {
      name: "remove a custom emoji", run: () => client.removeReaction(messageId, { type: "custom", emoji: "😍" }, 1),
      method: "POST", path: reactionPath,
      body: { operation: "remove", type: "custom", custom_emoji: "😍", part_index: 1 },
      response: queued, status: 202, result: queued,
    },
    {
      name: "start typing", run: () => client.startTyping(chatId), method: "POST", path: typingPath, status: 204,
    },
    {
      name: "stop typing", run: () => client.stopTyping(chatId), method: "DELETE", path: typingPath, status: 204,
    },
    {
      name: "edit text", run: () => client.editMessage(messageId, text), method: "PATCH", path: `/messages/${messageId}`,
      body: { text, part_index: 0 }, response: { id: messageId }, status: 200, result: messageId,
    },
    {
      name: "accept an edit with no response body", run: () => client.editMessage(messageId, text, 1),
      method: "PATCH", path: `/messages/${messageId}`, body: { text, part_index: 1 }, status: 204,
    },
    {
      name: "create a chat", run: () => client.createChat(chat.from, chat.to, text), method: "POST", path: "/chats",
      body: { from: chat.from, to: chat.to, message: { parts: [{ type: "text", value: text }] } },
      response: { chat: { id: chatId, message: { id: messageId } } }, status: 201, result: { chatId, messageId },
    },
    {
      name: "add a participant", run: () => client.addParticipant(chatId, "member@example.com"),
      method: "POST", path: `/chats/${chatId}/participants`, body: { handle: "member@example.com" },
      response: queued, status: 202, result: queued,
    },
  ];

  it.each(cases)("$name", async ({ run, method, path, body, response, status, result }) => {
    fetchMock.mockResolvedValueOnce(response ? Response.json(response, { status }) : new Response(null, { status }));
    await expect(run()).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [address, options] = fetchMock.mock.calls[0]!;
    expect(address).toBe(origin + path);
    expect(options?.method).toBe(method);
    expect(options?.redirect).toBe("error");
    expect(options?.headers).toEqual({
      Authorization: "Bearer test-token", ...(body && { "Content-Type": "application/json" }),
    });
    if (body) expect(JSON.parse(String(options?.body))).toEqual(body);
    else expect(options?.body).toBeUndefined();
  });
});

describe("Linq send limits and failures", () => {
  it("honors Retry-After before attempting a definitively rate-limited send again", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: { code: 1007, retry_after: 1 } }, {
        status: 429, headers: { "Retry-After": "3" },
      }))
      .mockResolvedValueOnce(Response.json(returnedMessage, { status: 202 }));
    const send = client.sendText(chat, text);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(send).resolves.toEqual({ chatId, messageId });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(fetchMock.mock.calls[1]?.[1]?.body);
    expect(db.prepare("SELECT count(*) AS count FROM linq_line_messages").get()?.count).toBe(1);
  });

  it.each([
    ["network failure", () => Promise.reject(new Error("sensitive upstream error"))],
    ["server error", async () => new Response(null, { status: 503 })],
    ["uncertain delivery", async () => Response.json({ error: { code: 4006 } }, { status: 409 })],
    ["unreadable success", async () => new Response("invalid", { status: 202 })],
  ])("does not retry after %s", async (_name, response) => {
    fetchMock.mockImplementation(response);
    const send = client.sendText(chat, text);
    await expect(send).rejects.toBeInstanceOf(LinqError);
    await expect(send).rejects.toMatchObject({ ambiguous: true });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(db.prepare("SELECT count(*) AS count FROM linq_line_messages").get()?.count).toBe(1);
  });

  it("shares the pair limit across groups and expires it after a minute", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => Response.json(returnedMessage, { status: 202 }));
    await Promise.all(Array.from({ length: 30 }, () => client.sendText(chat, text)));
    const secondChat = { ...chat, chatId: replyId, to: [chat.to[0]!, "+14155559876"] };
    await expect(client.sendText(secondChat, text)).rejects.toMatchObject({ retryAfterMs: 60_000 });
    expect(fetchMock).toHaveBeenCalledTimes(30);
    await vi.advanceTimersByTimeAsync(60_000);
    await client.sendText(secondChat, text);
    expect(fetchMock).toHaveBeenCalledTimes(31);
  });

  it("caps the line at 30 sends a minute across every chat, even to different members", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => Response.json(returnedMessage, { status: 202 }));
    for (let n = 0; n < 30; n++) {
      await client.sendText({ chatId, from: chat.from, to: [`+1415555${String(n).padStart(4, "0")}`] }, text);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    const stranger = { chatId: replyId, from: chat.from, to: ["+18885550000"] };
    await expect(client.sendText(stranger, text)).rejects.toMatchObject({ retryAfterMs: 30_000 });
    expect(fetchMock).toHaveBeenCalledTimes(30);
    await vi.advanceTimersByTimeAsync(30_000);
    await client.sendText(stranger, text);
    expect(fetchMock).toHaveBeenCalledTimes(31);
  });

  it("counts a late duplicate delivery against the daily line cap once", () => {
    const now = Date.now();
    const eventId = randomUUID();
    const parsed: ParsedEvent = {
      memberHandle: chat.to[0], receivingLine: chat.from, fromMe: false,
      event: {
        type: "message.received", chatId: chat.chatId, isGroup: true, messageId: randomUUID(), senderHandle: chat.to[0]!,
        text, media: [], textOnly: true, sentAt: now,
      },
    };
    expect(storage.acceptEvent(eventId, parsed, now)).toBe(true);
    // Past the dedupe window, but still in the inbox.
    storage.pruneInbox(now + 61 * 60_000);
    expect(db.prepare("SELECT count(*) AS count FROM linq_webhook_events").get()).toEqual({ count: 0 });
    expect(storage.acceptEvent(eventId, parsed, now + 61 * 60_000)).toBe(false);
    expect(db.prepare("SELECT count(*) AS count FROM linq_line_messages").get()).toEqual({ count: 1 });
  });

  it("blocks a send at the daily line cap, including deduplicated inbound volume", async () => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      db.prepare(`
        WITH RECURSIVE messages(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM messages WHERE n < 6999)
        INSERT INTO linq_line_messages (line, at) SELECT ?, ? FROM messages
      `).run(chat.from, now);
      const eventId = randomUUID();
      const parsed: ParsedEvent = {
        memberHandle: chat.to[0], receivingLine: chat.from, fromMe: false,
        event: {
          type: "message.received", chatId: chat.chatId, isGroup: true, messageId: randomUUID(), senderHandle: chat.to[0]!,
          text, media: [], textOnly: true, sentAt: now,
        },
      };
      expect(storage.acceptEvent(eventId, parsed, now)).toBe(true);
      expect(storage.acceptEvent(eventId, parsed, now)).toBe(false);
      await expect(client.sendText(chat, text)).rejects.toMatchObject({ retryAfterMs: 86_400_000 });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(db.prepare("SELECT count(*) AS count FROM linq_line_messages").get()?.count).toBe(7_000);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
