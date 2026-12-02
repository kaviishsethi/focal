import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { httpConfig } from "../../src/http/config.ts";
import { createHttpServer } from "../../src/http/server.ts";
import { envelope, parseEvent } from "../../src/imessage/events.ts";
import { verifySignature, webhookKey } from "../../src/imessage/signature.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";

const key = Buffer.alloc(32, 17);
const sentAt = Date.parse("2026-02-05T19:31:13.074Z");
const fixture = (name: string) => readFileSync(new URL(`../fixtures/linq/${name}.json`, import.meta.url));
const received = fixture("message.received");
const receivedEnvelope = envelope.parse(JSON.parse(received.toString()));
const senderHandle = "+12025559876";
const chatId = "8f392755-6865-4b18-880a-227f9d8b458f";
const messageId = "89e3566e-1d13-49e5-a8ee-48490d5bfeb7";

function signed(body: Buffer, at = Date.now(), id = randomUUID()): IncomingHttpHeaders {
  const timestamp = String(Math.floor(at / 1_000));
  const digest = createHmac("sha256", key).update(`${id}.${timestamp}.`).update(body).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${digest}` };
}

beforeEach(() => vi.stubEnv("LINQ_WEBHOOK_SECRET", `whsec_${key.toString("base64")}`));
afterEach(() => vi.unstubAllEnvs());

describe("Standard Webhooks signature", () => {
  const now = Date.parse("2026-02-05T19:31:14Z");

  it("verifies the raw body and accepts a matching v1 signature among other signatures", () => {
    const headers = signed(received, now);
    headers["webhook-signature"] = `v2,unsupported v1,${Buffer.alloc(32).toString("base64")} ${headers["webhook-signature"]}`;
    expect(verifySignature(webhookKey(), received, headers, now)).toBe(true);
    const reserialized = Buffer.from(JSON.stringify(JSON.parse(received.toString())));
    expect(verifySignature(webhookKey(), reserialized, headers, now)).toBe(false);
    expect(verifySignature(Buffer.alloc(32, 18), received, headers, now)).toBe(false);
  });

  it.each([-6, 6])("rejects a correctly signed timestamp offset by %s minutes", (minutes) => {
    expect(verifySignature(webhookKey(), received, signed(received, now + minutes * 60_000), now)).toBe(false);
  });

  it("rejects legacy headers", () => {
    const headers = signed(received, now);
    expect(verifySignature(webhookKey(), received, {
      "x-webhook-timestamp": headers["webhook-timestamp"],
      "x-webhook-signature": headers["webhook-signature"],
    }, now)).toBe(false);
  });
});

describe("Linq event mapping", () => {
  const reactionId = "9f8b1c2d-3e4f-5061-7283-94a5b6c7d8e9";
  const groupId = "550e8400-e29b-41d4-a716-446655440000";
  const groupMessageId = "550e8400-e29b-41d4-a716-446655440001";
  const groupMember = "+14155559876";

  it("maps a received message", () => {
    expect(parseEvent(receivedEnvelope)?.event).toEqual({
      type: "message.received", chatId, isGroup: false, messageId, senderHandle,
      text: "Hello!", media: [], textOnly: true, replyTo: undefined, sentAt,
    });
  });

  it.each(["reaction.added", "reaction.removed"])("maps %s", (type) => {
    expect(parseEvent(envelope.parse(JSON.parse(fixture(type).toString())))?.event).toEqual({
      type, chatId: groupId, messageId: groupMessageId, reactionId, reactionType: "love", partIndex: 0,
      senderHandle: groupMember, isFromMe: false, emoji: undefined, reactedAt: Date.parse("2025-11-23T17:35:00Z"),
    });
  });

  it.each([
    ["participant.added", "2025-11-23T17:40:00Z"],
    ["participant.removed", "2025-11-23T17:45:00Z"],
  ])("maps %s", (type, at) => {
    expect(parseEvent(envelope.parse(JSON.parse(fixture(type).toString())))?.event).toEqual({
      type, chatId: groupId, participantHandle: groupMember, at: Date.parse(at),
    });
  });

  it("maps attachments, link parts, email handles and thread replies", () => {
    const outbound = envelope.parse(JSON.parse(fixture("message.sent").toString()));
    const mixed = {
      ...receivedEnvelope,
      data: {
        ...receivedEnvelope.data,
        parts: [...(outbound.data.parts as unknown[]), { type: "link", value: "https://example.com" }],
        sender_handle: { handle: "Bluff.Member@Example.com" },
        reply_to: { message_id: groupMessageId, part_index: 0 },
      },
    };
    expect(parseEvent(mixed)?.event).toMatchObject({
      senderHandle: "bluff.member@example.com", replyTo: groupMessageId, text: "Hello from Linq!\nhttps://example.com",
      textOnly: false,
      media: [{
        id: "f13dda7d-ecac-49eb-b3fe-16fe286abf19", filename: "photo.jpg", mimeType: "image/jpeg",
        sizeBytes: 245678, url: "https://cdn.linqapp.com/attachments/a1b2c3d4/photo.jpg?signature=...",
      }],
    });
  });
});

describe("HTTP server", () => {
  let db: DatabaseSync;
  let service: ReturnType<typeof createHttpServer>;
  let port: number;
  const onAccepted = vi.fn();
  const logger = { warn: vi.fn() };

  async function listen(withKey = true) {
    service = createHttpServer({
      storage: new IMessageStorage(db), webhookKey: withKey ? webhookKey() : undefined, onAccepted, logger,
    });
    service.server.listen(0, httpConfig.host);
    await once(service.server, "listening");
    const address = service.server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP address");
    port = address.port;
  }

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    onAccepted.mockReset();
    logger.warn.mockReset();
    await listen();
  });

  afterEach(async () => {
    await service.close();
    db.close();
  });

  function call(method: string, path: string, body?: Buffer, headers?: IncomingHttpHeaders): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = request({ host: httpConfig.host, port, method, path, headers }, (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      });
      req.on("error", reject);
      // Using write makes requests without Content-Length use chunked encoding.
      if (body) req.write(body);
      req.end();
    });
  }

  it("serves health and returns 404 for unknown paths and methods", async () => {
    expect(await call("GET", "/healthz")).toBe(200);
    expect(await call("GET", "/no-such-route")).toBe(404);
    expect(await call("GET", "/webhooks/linq")).toBe(404);
    expect(await call("POST", "/healthz")).toBe(404);
  });

  it("returns 413 for both declared and streamed oversized bodies", async () => {
    const body = Buffer.alloc(httpConfig.maxBodyBytes + 1);
    expect(await call("POST", "/webhooks/linq", body, { "content-length": String(body.length) })).toBe(413);
    expect(await call("POST", "/webhooks/linq", body)).toBe(413);
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("stores the event in the inbox before answering, once per event_id", async () => {
    const path = "/webhooks/linq?version=2026-02-03";
    expect(await call("POST", path, received, signed(received))).toBe(200);
    expect(db.prepare("SELECT event_id, chat_id, state, attempts FROM linq_inbox").all()).toEqual([{
      event_id: receivedEnvelope.event_id, chat_id: chatId, state: "pending", attempts: 0,
    }]);
    expect(JSON.parse(String(db.prepare("SELECT event FROM linq_inbox").get()!.event))).toMatchObject({ text: "Hello!" });
    expect(await call("POST", path, received, signed(received))).toBe(200);
    expect(onAccepted).toHaveBeenCalledOnce();
    expect(db.prepare("SELECT count(*) AS count FROM linq_inbox").get()).toEqual({ count: 1 });
    expect(db.prepare("SELECT * FROM imessage_members").get()).toEqual({ handle: senderHandle, display_name: null });
  });

  it("dedupes Bluff's own messages and reactions without storing them for processing", async () => {
    const own = Buffer.from(JSON.stringify({
      ...receivedEnvelope, event_id: randomUUID(),
      data: { ...receivedEnvelope.data, sender_handle: { handle: "+12025551234", is_me: true } },
    }));
    const reaction = JSON.parse(fixture("reaction.added").toString());
    const ownReaction = Buffer.from(JSON.stringify({ ...reaction, data: { ...reaction.data, is_from_me: true } }));
    expect(await call("POST", "/webhooks/linq", own, signed(own))).toBe(200);
    expect(await call("POST", "/webhooks/linq", ownReaction, signed(ownReaction))).toBe(200);
    expect(db.prepare("SELECT count(*) AS count FROM linq_webhook_events").get()).toEqual({ count: 2 });
    expect(db.prepare("SELECT count(*) AS count FROM linq_inbox").get()).toEqual({ count: 0 });
    expect(db.prepare("SELECT count(*) AS count FROM imessage_members").get()).toEqual({ count: 0 });
  });

  it("rejects unverified requests and logs only the event ID for a supported envelope it ignores", async () => {
    expect(await call("POST", "/webhooks/linq", received)).toBe(401);
    const unsupported = fixture("message.sent");
    expect(await call("POST", "/webhooks/linq", unsupported, signed(unsupported))).toBe(200);
    const { event_id: eventId } = envelope.parse(JSON.parse(unsupported.toString()));
    expect(logger.warn.mock.calls).toEqual([["Ignored Linq webhook", { eventId }]]);
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("keeps the webhook route off without a signing key", async () => {
    await service.close();
    await listen(false);
    expect(await call("POST", "/webhooks/linq", received, signed(received))).toBe(404);
    expect(await call("GET", "/healthz")).toBe(200);
  });
});
