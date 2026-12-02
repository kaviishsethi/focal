import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent, ParsedEvent } from "../../src/imessage/events.ts";
import { LinqInbox } from "../../src/imessage/inbox.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";

const start = Date.parse("2026-12-02T01:00:00Z");
const minute = 60_000;
const day = 24 * 60 * minute;

function parsed(chatId: string, text: string): ParsedEvent {
  const event: ChatEvent = {
    type: "message.received", chatId, isGroup: true, messageId: randomUUID(), senderHandle: "+14155550001",
    text, media: [], textOnly: true, sentAt: Date.now(),
  };
  return { event, memberHandle: "+14155550001", fromMe: false };
}

let db: DatabaseSync;
let storage: IMessageStorage;
let inbox: LinqInbox | undefined;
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
const states = () => db.prepare("SELECT state, count(*) AS count FROM linq_inbox GROUP BY state ORDER BY state").all();

describe("Linq inbox", () => {
  it("finishes on restart an event stored before a crash, and processes a duplicate delivery once", async () => {
    const eventId = randomUUID();
    const take = parsed("chat-a", "stored, then the process died");
    expect(storage.acceptEvent(eventId, take)).toBe(true);
    // The restarted process opens the same database.
    const handled: ChatEvent[] = [];
    inbox = new LinqInbox(new IMessageStorage(db), async (event) => { handled.push(event); }, logger);
    inbox.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(texts(handled)).toEqual(["stored, then the process died"]);
    expect(storage.acceptEvent(eventId, take)).toBe(false);
    inbox.kick();
    await vi.advanceTimersByTimeAsync(0);
    expect(handled).toHaveLength(1);
    expect(states()).toEqual([{ state: "done", count: 1 }]);
  });

  it("processes each chat in order, and chats independently", async () => {
    const handled: string[] = [];
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
    inbox = new LinqInbox(storage, async (event) => {
      if (event.type !== "message.received") return;
      if (event.text === "a1") await firstHeld;
      handled.push(event.text);
    }, logger);
    for (const [chat, text] of [["chat-a", "a1"], ["chat-a", "a2"], ["chat-b", "b1"], ["chat-a", "a3"]] as const) {
      storage.acceptEvent(randomUUID(), parsed(chat, text));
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
    inbox = new LinqInbox(storage, async (event) => {
      if (event.type !== "message.received") return;
      const left = failures.get(event.text) ?? 0;
      if (left > 0) {
        failures.set(event.text, left - 1);
        throw new Error(event.text);
      }
      handled.push(event.text);
    }, logger);
    for (const text of ["flaky", "after flaky"]) storage.acceptEvent(randomUUID(), parsed("chat-a", text));
    inbox.start();
    await vi.advanceTimersByTimeAsync(999);
    expect(handled).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_001);
    expect(handled).toEqual(["flaky", "after flaky"]);

    storage.acceptEvent(randomUUID(), parsed("chat-a", "broken"));
    storage.acceptEvent(randomUUID(), parsed("chat-a", "after broken"));
    inbox.kick();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(handled).toEqual(["flaky", "after flaky", "after broken"]);
    expect(states()).toEqual([{ state: "done", count: 3 }, { state: "failed", count: 1 }]);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/flaky|broken/);
  });

  it("prunes processed events after a week and dedupe rows past Linq's retry window", async () => {
    inbox = new LinqInbox(storage, async () => {}, logger);
    storage.acceptEvent("old-event", parsed("chat-a", "old"));
    inbox.start();
    await vi.advanceTimersByTimeAsync(0);
    storage.acceptEvent("pending-event", parsed("chat-b", "never handled"), start);
    db.prepare("UPDATE linq_inbox SET next_at = ? WHERE event_id = 'pending-event'").run(start + 30 * day);

    vi.setSystemTime(start + 61 * minute);
    storage.pruneInbox(Date.now());
    expect(db.prepare("SELECT count(*) AS count FROM linq_webhook_events").get()).toEqual({ count: 0 });
    expect(db.prepare("SELECT event_id FROM linq_inbox ORDER BY seq").all())
      .toEqual([{ event_id: "old-event" }, { event_id: "pending-event" }]);
    // Still in the inbox, so a late redelivery is still a repeat.
    expect(storage.acceptEvent("old-event", parsed("chat-a", "old"))).toBe(false);

    vi.setSystemTime(start + 7 * day + minute);
    storage.pruneInbox(Date.now());
    expect(db.prepare("SELECT event_id FROM linq_inbox").all()).toEqual([{ event_id: "pending-event" }]);
  });
});
