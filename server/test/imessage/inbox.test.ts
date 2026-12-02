import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent, ParsedEvent } from "../../src/imessage/events.ts";
import { IMessageInbox } from "../../src/imessage/inbox.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const minute = 60_000;
const day = 24 * 60 * minute;

/** A member's message as the webhook parses it, under its msg_ ID. */
function parsed(chatId: string, text: string, messageId = `msg_${randomUUID().replaceAll("-", "")}`): ParsedEvent {
  const event: ChatEvent = {
    type: "message.received", chatId, messageId, guid: randomUUID().toUpperCase(), senderHandle: "+14155550001",
    text, media: [], textOnly: true, sentAt: Date.now(),
  };
  return { eventId: messageId, event, memberHandle: "+14155550001" };
}

let db: DatabaseSync;
let storage: IMessageStorage;
let inbox: IMessageInbox | undefined;
const logger = { warn: vi.fn() };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  db = new DatabaseSync(":memory:");
  storage = new IMessageStorage(db);
  logger.warn.mockReset();
});

afterEach(async () => {
  await inbox?.stop();
  inbox = undefined;
  db.close();
  vi.useRealTimers();
});

const texts = (handled: ChatEvent[]) => handled.map((event) => event.type === "message.received" ? event.text : "");
const states = () => db.prepare("SELECT state, count(*) AS count FROM imessage_inbox GROUP BY state ORDER BY state").all();

describe("iMessage inbox", () => {
  it("finishes on restart an event stored before a crash, and processes a duplicate delivery once", async () => {
    const take = parsed("cht_a", "stored, then the process died");
    expect(storage.acceptEvent(take)).toBe(true);
    // The restarted process opens the same database.
    const handled: ChatEvent[] = [];
    inbox = new IMessageInbox(new IMessageStorage(db), async (event) => { handled.push(event); }, logger);
    inbox.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(texts(handled)).toEqual(["stored, then the process died"]);
    // messages.dev redelivers with a new delivery ID but the same msg_ ID.
    expect(storage.acceptEvent(take)).toBe(false);
    inbox.kick();
    await vi.advanceTimersByTimeAsync(0);
    expect(handled).toHaveLength(1);
    expect(states()).toEqual([{ state: "done", count: 1 }]);
  });

  it("processes each chat in order, and chats independently", async () => {
    const handled: string[] = [];
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
    inbox = new IMessageInbox(storage, async (event) => {
      if (event.type !== "message.received") return;
      if (event.text === "a1") await firstHeld;
      handled.push(event.text);
    }, logger);
    for (const [chat, text] of [["cht_a", "a1"], ["cht_a", "a2"], ["cht_b", "b1"], ["cht_a", "a3"]] as const) {
      storage.acceptEvent(parsed(chat, text));
      inbox.kick();
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(handled).toEqual(["b1"]);
    releaseFirst();
    await vi.advanceTimersByTimeAsync(0);
    expect(handled).toEqual(["b1", "a1", "a2", "a3"]);
  });

  it("retries a failing event with backoff before the chat's later events, then gives up and moves on", async () => {
    const handled: string[] = [];
    const failures = new Map([["flaky", 2], ["broken", Infinity]]);
    inbox = new IMessageInbox(storage, async (event) => {
      if (event.type !== "message.received") return;
      const left = failures.get(event.text) ?? 0;
      if (left > 0) {
        failures.set(event.text, left - 1);
        throw new Error(event.text);
      }
      handled.push(event.text);
    }, logger);
    for (const text of ["flaky", "after flaky"]) storage.acceptEvent(parsed("cht_a", text));
    inbox.start();
    await vi.advanceTimersByTimeAsync(999);
    expect(handled).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_001);
    expect(handled).toEqual(["flaky", "after flaky"]);

    storage.acceptEvent(parsed("cht_a", "broken"));
    storage.acceptEvent(parsed("cht_a", "after broken"));
    inbox.kick();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(handled).toEqual(["flaky", "after flaky", "after broken"]);
    expect(states()).toEqual([{ state: "done", count: 3 }, { state: "failed", count: 1 }]);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/flaky|broken/);
  });

  it("prunes processed events and message IDs after a week, and dedupe rows after an hour", async () => {
    inbox = new IMessageInbox(storage, async () => {}, logger);
    const old = parsed("cht_a", "old", "msg_old");
    storage.acceptEvent(old);
    inbox.start();
    await vi.advanceTimersByTimeAsync(0);
    storage.acceptEvent(parsed("cht_b", "never handled", "msg_pending"), start);
    db.prepare("UPDATE imessage_inbox SET next_at = ? WHERE event_id = 'msg_pending'").run(start + 30 * day);

    vi.setSystemTime(start + 61 * minute);
    storage.pruneInbox(Date.now());
    expect(db.prepare("SELECT count(*) AS count FROM imessage_webhook_events").get()).toEqual({ count: 0 });
    expect(db.prepare("SELECT event_id FROM imessage_inbox ORDER BY seq").all())
      .toEqual([{ event_id: "msg_old" }, { event_id: "msg_pending" }]);
    // Still in the inbox, so a late redelivery is still a repeat.
    expect(storage.acceptEvent(old)).toBe(false);

    vi.setSystemTime(start + 7 * day + minute);
    storage.pruneInbox(Date.now());
    expect(db.prepare("SELECT event_id FROM imessage_inbox").all()).toEqual([{ event_id: "msg_pending" }]);
    expect(db.prepare("SELECT message_id FROM imessage_messages").all()).toEqual([]);
  });
});
