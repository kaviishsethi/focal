import { createHmac } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { httpConfig } from "../../src/http/config.ts";
import { createHttpServer } from "../../src/http/server.ts";
import { envelope, parseEvent } from "../../src/imessage/events.ts";
import { verifySignature, webhookSecret } from "../../src/imessage/signature.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";

const secret = "whsec_test_not_a_real_secret";
const fixture = (name: string) => readFileSync(new URL(`../fixtures/imessage/${name}.json`, import.meta.url));
const received = fixture("message.received");
const receivedDelivery = envelope.parse(JSON.parse(received.toString()));
const senderHandle = "+15559876543";
const chatId = "cht_def456";

function signed(body: Buffer, at = Date.now(), key = secret): IncomingHttpHeaders {
  const timestamp = String(at);
  const signature = createHmac("sha256", key).update(`${timestamp}.${body.toString()}`).digest("hex");
  return { "x-webhook-signature": signature, "x-webhook-timestamp": timestamp, "x-webhook-delivery-id": `dlv_${at}` };
}

/** The same object delivered again: a new delivery ID, the same msg_ or rxn_ ID. */
function redelivered(body: Buffer, deliveryId: string): Buffer {
  return Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), delivery_id: deliveryId }));
}

beforeEach(() => vi.stubEnv("MESSAGES_DEV_WEBHOOK_SECRET", secret));
afterEach(() => vi.unstubAllEnvs());

describe("messages.dev webhook signature", () => {
  const now = 1710000000123;

  it("accepts a valid signature over the raw body", () => {
    expect(verifySignature(webhookSecret(), received, signed(received, now), now)).toBe(true);
  });

  it("rejects the wrong secret", () => {
    expect(verifySignature(webhookSecret(), received, signed(received, now, "whsec_someone_else"), now)).toBe(false);
  });

  it.each([-6, 6])("rejects a correctly signed timestamp %s minutes off", (minutes) => {
    expect(verifySignature(webhookSecret(), received, signed(received, now + minutes * 60_000), now)).toBe(false);
  });

  it("rejects a body changed by one byte", () => {
    const changed = Buffer.from(received);
    changed[changed.indexOf("Hey")] = "h".charCodeAt(0);
    expect(verifySignature(webhookSecret(), changed, signed(received, now), now)).toBe(false);
  });

  it("rejects an unsigned request, and a signature that isn't lowercase hex", () => {
    expect(verifySignature(webhookSecret(), received, {}, now)).toBe(false);
    expect(verifySignature(webhookSecret(), received, { "x-webhook-timestamp": String(now) }, now)).toBe(false);
    const headers = signed(received, now);
    expect(verifySignature(webhookSecret(), received, {
      ...headers, "x-webhook-signature": String(headers["x-webhook-signature"]).toUpperCase(),
    }, now)).toBe(false);
  });
});

describe("messages.dev event parsing", () => {
  it("maps a received message under its msg_ ID, with its GUID", () => {
    expect(parseEvent(receivedDelivery)).toEqual({
      eventId: "msg_abc123", memberHandle: senderHandle,
      message: { messageId: "msg_abc123", guid: "6F2C7A4E-1B3D-4E5F-8A9B-0C1D2E3F4A5B", chatId, fromMe: false, outboxId: undefined, sentAt: 1710000000000 },
      event: {
        type: "message.received", chatId, messageId: "msg_abc123", guid: "6F2C7A4E-1B3D-4E5F-8A9B-0C1D2E3F4A5B",
        senderHandle, text: "Hey there!", media: [], textOnly: true, replyToGuid: undefined, sentAt: 1710000000000,
      },
    });
  });

  it("maps attachments, Apple ID senders, voice memos and replies by GUID", () => {
    const parse = (data: object) => parseEvent({ ...receivedDelivery, data: { ...receivedDelivery.data, ...data } })?.event;
    expect(parse({
      sender: "focal.Member@Example.com", text: "look at this", reply_to_guid: "PARENT-GUID",
      attachments: [{ filename: "IMG_1234.jpg", mime_type: "image/jpeg", size: 245760, url: "https://storage.convex.cloud/receipt" }],
    })).toMatchObject({
      senderHandle: "focal.member@example.com", replyToGuid: "PARENT-GUID", text: "look at this", textOnly: false,
      media: [{ url: "https://storage.convex.cloud/receipt", mimeType: "image/jpeg" }],
    });
    expect(parse({ text: null, is_audio_message: true, attachments: [{ filename: "Audio Message.caf", mime_type: "audio/x-caf", size: 24576, url: null }] }))
      .toMatchObject({ text: "", media: [], textOnly: false });
  });

  it("maps added and removed reactions apart, though they share an rxn_ ID", () => {
    const added = parseEvent(envelope.parse(JSON.parse(fixture("reaction.added").toString())));
    const removed = parseEvent(envelope.parse(JSON.parse(fixture("reaction.removed").toString())));
    expect(added).toEqual({
      eventId: "rxn_abc123:added", memberHandle: senderHandle,
      event: {
        type: "reaction.added", chatId, messageId: "msg_out789", reactionId: "rxn_abc123", reactionType: "love",
        senderHandle, added: true, sentAt: 1710000002000,
      },
    });
    expect(removed).toMatchObject({ eventId: "rxn_abc123:removed", event: { type: "reaction.removed", added: false } });
  });

  it("keeps focal's own message as IDs only, and its own reaction as nothing to process", () => {
    expect(parseEvent(envelope.parse(JSON.parse(fixture("message.sent").toString())))).toEqual({
      eventId: "msg_out789",
      message: { messageId: "msg_out789", guid: "9A8B7C6D-5E4F-4A3B-8C2D-1E0F9A8B7C6D", chatId, fromMe: true, outboxId: "obx_abc123", sentAt: 1710000001000 },
    });
    const reaction = envelope.parse(JSON.parse(fixture("reaction.added").toString()));
    expect(parseEvent({ ...reaction, data: { ...reaction.data, is_from_me: true } })).toEqual({ eventId: "rxn_abc123:added" });
  });

  it("ignores events focal doesn't take and refuses contradictory ones", () => {
    expect(parseEvent({ ...receivedDelivery, event: "typing.started" })).toBeUndefined();
    const reaction = envelope.parse(JSON.parse(fixture("reaction.added").toString()));
    expect(() => parseEvent({ ...reaction, data: { ...reaction.data, added: false } })).toThrow();
  });
});

describe("HTTP server", () => {
  let db: DatabaseSync;
  let service: ReturnType<typeof createHttpServer>;
  let port: number;
  const onAccepted = vi.fn();
  const logger = { warn: vi.fn() };
  const path = "/messages-dev/webhook";

  async function listen(withSecret = true) {
    service = createHttpServer({
      storage: new IMessageStorage(db), webhookSecret: withSecret ? webhookSecret() : undefined, onAccepted, logger,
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

  function call(method: string, target: string, body?: Buffer, headers?: IncomingHttpHeaders): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = request({ host: httpConfig.host, port, method, path: target, headers }, (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      });
      req.on("error", reject);
      // Using write makes requests without Content-Length use chunked encoding.
      if (body) req.write(body);
      req.end();
    });
  }

  const count = (table: string) => db.prepare(`SELECT count(*) AS count FROM ${table}`).get();

  it("serves health and returns 404 for unknown paths and methods", async () => {
    expect(await call("GET", "/healthz")).toBe(200);
    expect(await call("GET", "/no-such-route")).toBe(404);
    expect(await call("GET", path)).toBe(404);
    expect(await call("POST", "/healthz")).toBe(404);
  });

  it("returns 413 for both declared and streamed oversized bodies", async () => {
    const body = Buffer.alloc(httpConfig.maxBodyBytes + 1);
    expect(await call("POST", path, body, { "content-length": String(body.length) })).toBe(413);
    expect(await call("POST", path, body)).toBe(413);
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("stores the event in the inbox before answering, once per msg_ ID across redeliveries", async () => {
    expect(await call("POST", path, received, signed(received))).toBe(200);
    expect(db.prepare("SELECT event_id, chat_id, state, attempts FROM imessage_inbox").all()).toEqual([{
      event_id: "msg_abc123", chat_id: chatId, state: "pending", attempts: 0,
    }]);
    expect(JSON.parse(String(db.prepare("SELECT event FROM imessage_inbox").get()!.event))).toMatchObject({ text: "Hey there!" });
    const again = redelivered(received, "dlv_retry1");
    expect(await call("POST", path, again, signed(again))).toBe(200);
    expect(onAccepted).toHaveBeenCalledOnce();
    expect(count("imessage_inbox")).toEqual({ count: 1 });
    expect(db.prepare("SELECT * FROM imessage_members").get()).toEqual({ handle: senderHandle, display_name: null });
  });

  it("handles a redelivered reaction once, and its removal as its own event", async () => {
    const added = fixture("reaction.added");
    const removed = fixture("reaction.removed");
    for (const body of [added, redelivered(added, "dlv_retry2"), removed, redelivered(removed, "dlv_retry3")]) {
      expect(await call("POST", path, body, signed(body))).toBe(200);
    }
    expect(db.prepare("SELECT event_id FROM imessage_inbox ORDER BY seq").all())
      .toEqual([{ event_id: "rxn_abc123:added" }, { event_id: "rxn_abc123:removed" }]);
    expect(onAccepted).toHaveBeenCalledTimes(2);
  });

  it("records focal's own message against its outbox item, and processes neither it nor its own reactions", async () => {
    const sent = fixture("message.sent");
    const reaction = JSON.parse(fixture("reaction.added").toString());
    const ownReaction = Buffer.from(JSON.stringify({ ...reaction, data: { ...reaction.data, is_from_me: true } }));
    expect(await call("POST", path, sent, signed(sent))).toBe(200);
    expect(await call("POST", path, ownReaction, signed(ownReaction))).toBe(200);
    expect(count("imessage_webhook_events")).toEqual({ count: 2 });
    expect(count("imessage_inbox")).toEqual({ count: 0 });
    expect(count("imessage_members")).toEqual({ count: 0 });
    expect(new IMessageStorage(db).sentMessage("obx_abc123")).toMatchObject({ messageId: "msg_out789", guid: "9A8B7C6D-5E4F-4A3B-8C2D-1E0F9A8B7C6D" });
    // Each new delivery is announced: message.sent wakes a send waiting for it.
    expect(onAccepted).toHaveBeenCalledTimes(2);
  });

  it("rejects unverified requests and logs only the event name for one it ignores", async () => {
    expect(await call("POST", path, received)).toBe(401);
    expect(await call("POST", path, received, signed(received, Date.now(), "whsec_wrong"))).toBe(401);
    const unsupported = Buffer.from(JSON.stringify({ ...receivedDelivery, event: "typing.started" }));
    expect(await call("POST", path, unsupported, signed(unsupported))).toBe(200);
    expect(logger.warn.mock.calls).toEqual([["Ignored iMessage webhook", { event: "typing.started" }]]);
    expect(count("imessage_webhook_events")).toEqual({ count: 0 });
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("answers 400 to a verified but malformed delivery, and stores nothing", async () => {
    const malformed = Buffer.from(JSON.stringify({ ...receivedDelivery, data: { ...receivedDelivery.data, id: "not-a-msg-id" } }));
    expect(await call("POST", path, malformed, signed(malformed))).toBe(400);
    expect(count("imessage_webhook_events")).toEqual({ count: 0 });
  });

  it("keeps the webhook route off without a signing secret", async () => {
    await service.close();
    await listen(false);
    expect(await call("POST", path, received, signed(received))).toBe(404);
    expect(await call("GET", "/healthz")).toBe(200);
  });
});
