import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { config, decideOffer } from "../../src/basket/index.ts";
import type { Belief } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { botConfig } from "../../src/bot/config.ts";
import { BotStorage } from "../../src/bot/storage.ts";

const now = Date.parse("2026-12-02T01:00:00Z");

it("purges expired messages and marks only expired open offers ignored, keeping the belief receipts", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const storage = new BotStorage(db);
    const { retentionMs } = botConfig;
    const { offerLifetimeMs } = config;
    const old = { messageId: "1", memberId: "7", memberName: "Sam", text: "old", at: now - retentionMs - 1 };
    const edge = { ...old, messageId: "2", text: "exactly 48h", at: now - retentionMs };
    storage.addMessage("-1", old);
    storage.addMessage("-1", edge);

    const belief: Belief = {
      id: "belief", groupId: "-1", memberId: "7", messageIds: ["1"],
      quote: "nvda is going higher", subject: "NVIDIA", direction: "up", horizon: "weeks",
      confidence: "high", tell: null, at: old.at,
    };
    expect(storage.addBelief(belief, now)).toBe(true);
    expect(storage.addBelief(belief, now)).toBe(false);
    const decision = decideOffer(belief, { id: "7", name: "Sam" }, [], recordedCatalog().forTime(now), now);
    if (decision.kind !== "offer") throw new Error(decision.reason);
    expect(decision.basket.legs.map(({ kind }) => kind)).toEqual(["perp", "event"]);
    const basket = { ...decision.basket, offeredAt: now - offerLifetimeMs - 1 };
    storage.reserveOffer("expired", basket);
    storage.reserveOffer("called", basket);
    storage.reserveOffer("edge", { ...basket, offeredAt: now - offerLifetimeMs });
    db.prepare("UPDATE offers SET status = 'called' WHERE id = 'called'").run();

    const row = db.prepare("SELECT basket FROM offers WHERE id = 'expired'").get();
    expect(JSON.parse(String(row?.basket)).legs[1]).toMatchObject({
      deposit: expect.any(String),
      averagePrice: expect.any(String),
      estimatedContractsMicro: expect.any(String),
      estimatedPayout: expect.any(String),
    });
    expect(storage.basket("expired")).toEqual(basket);
    expect(storage.basket("missing")).toBeUndefined();

    storage.sweep(now);
    expect(db.prepare("SELECT messageId FROM messages").all()).toEqual([{ messageId: "2" }]);
    expect(db.prepare("SELECT quote FROM beliefs").get()).toEqual({ quote: belief.quote });
    expect(db.prepare("SELECT id, status FROM offers ORDER BY id").all()).toEqual([
      { id: "called", status: "called" }, { id: "edge", status: "open" }, { id: "expired", status: "ignored" },
    ]);
  } finally {
    db.close();
  }
});

it("reads only the latest thirty messages in the last two hours, in chronological order", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const storage = new BotStorage(db);
    const source = { memberId: "7", memberName: "Sam", text: "same second", at: now };
    storage.addMessage("-1", { ...source, messageId: "99", at: now - botConfig.read.windowMs - 1 });
    storage.addMessage("-2", { ...source, messageId: "100" });
    for (let id = 1; id <= 31; id++) storage.addMessage("-1", { ...source, messageId: String(id), replyTo: "1" });
    const window = storage.window("-1", now);
    expect(window.messages.map(({ messageId }) => Number(messageId))).toEqual(
      Array.from({ length: 30 }, (_, index) => index + 2),
    );
    expect(window.messages[0]?.replyTo).toBe("1");
  } finally {
    db.close();
  }
});
