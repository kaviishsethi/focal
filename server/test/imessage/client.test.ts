import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessagesDevClient, MessagesDevError } from "../../src/imessage/client.ts";
import { hourlyRequests, IMessageStorage } from "../../src/imessage/storage.ts";

const origin = "https://api.messages.dev/v1";
const line = "+15551234567";
const chatId = "cht_abc123";
const pending = { id: "obx_abc123", status: "pending", request_id: "req_abc123" };
const text = "Hey team!";

let db: DatabaseSync;
let storage: IMessageStorage;
let client: MessagesDevClient;
const fetchMock = vi.fn<typeof fetch>();
const accepted = async () => Response.json(pending, { status: 201 });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-12-02T01:00:00Z"));
  vi.stubEnv("MESSAGES_DEV_API_KEY", "sk_test_not_a_real_key");
  db = new DatabaseSync(":memory:");
  storage = new IMessageStorage(db);
  fetchMock.mockReset();
  client = new MessagesDevClient(storage, line, fetchMock);
});

afterEach(() => {
  db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("messages.dev request shapes", () => {
  const cases: {
    name: string; run: () => Promise<unknown>; method: string; path: string;
    body?: object; response: object; status: number; result?: unknown;
  }[] = [
    {
      name: "send text into a group", run: () => client.sendMessage(chatId, text), method: "POST", path: "/messages",
      body: { from: line, to: chatId, text }, response: pending, status: 201, result: "obx_abc123",
    },
    {
      name: "send a reply", run: () => client.sendMessage(chatId, text, "msg_parent"), method: "POST", path: "/messages",
      body: { from: line, to: chatId, text, reply_to: "msg_parent" }, response: pending, status: 201, result: "obx_abc123",
    },
    {
      name: "send a 1:1 message to an Apple ID", run: () => client.sendMessage("maya@example.com", text), method: "POST",
      path: "/messages", body: { from: line, to: "maya@example.com", text }, response: pending, status: 201, result: "obx_abc123",
    },
    {
      name: "send a tapback", run: () => client.sendReaction(chatId, "msg_card", "like"), method: "POST", path: "/reactions",
      body: { from: line, to: chatId, message_id: "msg_card", type: "like" }, response: pending, status: 201, result: "obx_abc123",
    },
    {
      name: "start typing", run: () => client.typing(chatId), method: "POST", path: "/typing",
      body: { from: line, to: chatId, state: "on" }, response: pending, status: 201,
    },
    {
      name: "read an outbox item", run: () => client.outboxStatus("obx_abc123"), method: "GET", path: "/outbox?id=obx_abc123",
      response: { id: "obx_abc123", status: "failed", error: "not delivered", attempts: 3, max_attempts: 3 }, status: 200, result: "failed",
    },
    {
      name: "tell a group from the line's chats", run: () => client.isGroup(chatId), method: "GET",
      path: "/chats?from=%2B15551234567&limit=100", status: 200, result: true,
      response: { data: [{ id: "cht_other", is_group: false }, { id: chatId, is_group: true, participants: [] }], has_more: false },
    },
  ];

  it.each(cases)("$name", async ({ run, method, path, body, response, status, result }) => {
    fetchMock.mockResolvedValueOnce(Response.json(response, { status }));
    await expect(run()).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [address, options] = fetchMock.mock.calls[0]!;
    expect(address).toBe(origin + path);
    expect(options?.method).toBe(method);
    expect(options?.redirect).toBe("error");
    expect(options?.headers).toEqual({
      Authorization: "Bearer sk_test_not_a_real_key", ...(body && { "Content-Type": "application/json" }),
    });
    if (body) expect(JSON.parse(String(options?.body))).toEqual(body);
    else expect(options?.body).toBeUndefined();
  });

  it("says a chat it can't find among the newest is unknown, and a 1:1 chat isn't a group", async () => {
    fetchMock.mockResolvedValue(Response.json({ data: [{ id: chatId, is_group: false }] }));
    await expect(client.isGroup(chatId)).resolves.toBe(false);
    fetchMock.mockResolvedValue(Response.json({ data: [] }));
    await expect(client.isGroup(chatId)).resolves.toBeUndefined();
  });
});

describe("messages.dev limits and failures", () => {
  it("honors Retry-After before sending again after a 429", async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: { type: "rate_limit_error", code: "rate_limit_exceeded" } }, {
        status: 429, headers: { "Retry-After": "3" },
      }))
      .mockImplementationOnce(accepted);
    const send = client.sendMessage(chatId, text);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(send).resolves.toBe("obx_abc123");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(fetchMock.mock.calls[1]?.[1]?.body);
  });

  it("refuses, without waiting, a 429 that asks for longer than a minute", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: "sandbox_quota_exceeded" } }, {
      status: 429, headers: { "Retry-After": "3600" },
    }));
    await expect(client.sendMessage(chatId, text)).rejects.toMatchObject({
      name: "MessagesDevError", ambiguous: false, code: "sandbox_quota_exceeded", retryAfterMs: 3_600_000,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("refuses a send to a handle that has never messaged the line, unambiguously", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      error: { type: "invalid_request_error", code: "contact_has_not_messaged", message: "Cannot send to a contact who has not messaged this line first.", param: "to" },
    }, { status: 403 }));
    await expect(client.sendMessage("maya@example.com", text)).rejects.toMatchObject({
      status: 403, code: "contact_has_not_messaged", ambiguous: false,
    });
  });

  it.each([
    ["network failure", () => Promise.reject(new Error("sensitive upstream error"))],
    ["server error", async () => new Response(null, { status: 503 })],
    ["timeout", async () => new Response(null, { status: 408 })],
    ["unreadable success", async () => new Response("invalid", { status: 201 })],
    ["success without an outbox item", async () => Response.json({ status: "pending" }, { status: 201 })],
  ])("never retries after %s, which may have been sent", async (_name, response) => {
    fetchMock.mockImplementation(response);
    const send = client.sendMessage(chatId, text);
    await expect(send).rejects.toBeInstanceOf(MessagesDevError);
    await expect(send).rejects.toMatchObject({ ambiguous: true });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("spaces the line's messages and tapbacks a second apart, across chats", async () => {
    const at: number[] = [];
    fetchMock.mockImplementation(async () => {
      at.push(Date.now());
      return Response.json(pending, { status: 201 });
    });
    const start = Date.now();
    const sends = [client.sendMessage(chatId, text), client.sendMessage("cht_other", text), client.sendReaction(chatId, "msg_card", "love")];
    // Typing isn't a message: it goes straight away.
    await client.typing(chatId);
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(sends);
    expect(at.map((time) => time - start)).toEqual([0, 0, 1_000, 2_000]);
  });

  it("keeps the key's hourly request budget across restarts, holding the last of it back from typing", async () => {
    fetchMock.mockImplementation(accepted);
    const now = Date.now();
    db.prepare(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
      INSERT INTO imessage_requests (at) SELECT ? FROM n
    `).run(hourlyRequests - 101, now);
    await client.typing(chatId);
    await expect(client.typing(chatId)).rejects.toMatchObject({ name: "MessagesDevError", retryAfterMs: 3_600_000 });
    expect(fetchMock).toHaveBeenCalledOnce();

    // A restarted process sees the same budget: sends may use what typing may not.
    const restarted = new MessagesDevClient(new IMessageStorage(db), line, fetchMock);
    for (let n = 0; n < 100; n++) await restarted.outboxStatus("obx_abc123").catch(() => {});
    expect(fetchMock).toHaveBeenCalledTimes(101);
    await expect(restarted.sendMessage(chatId, text)).rejects.toMatchObject({ ambiguous: false, retryAfterMs: 3_600_000 });
    expect(fetchMock).toHaveBeenCalledTimes(101);

    vi.setSystemTime(now + 60 * 60_000 + 1);
    await expect(restarted.sendMessage(chatId, text)).resolves.toBe("obx_abc123");
  });
});
