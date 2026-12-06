import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { config, decideOffer, retrieveMarkets } from "../../src/basket/index.ts";
import type { Belief } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import { botConfig } from "../../src/bot/config.ts";
import { BotStorage, UnknownBotSchemaError } from "../../src/bot/storage.ts";
import { createTabStore } from "../../src/ledger/index.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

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
      kind: "price", id: "belief", groupId: "-1", memberId: "7", messageIds: ["1"],
      quote: "nvda is going higher", subject: "NVIDIA", ticker: "NVDA", assetClass: "equity", direction: "up",
      horizon: "weeks", confidence: "high", tell: null, at: old.at,
    };
    expect(storage.addBelief(belief, now)).toBe(true);
    expect(storage.addBelief(belief, now)).toBe(false);
    const decision = decideOffer(belief, [], recordedCatalog().forTime(now), now);
    if (decision.kind !== "offer") throw new Error(decision.reason);
    expect(decision.basket.legs.map(({ kind }) => kind)).toEqual(["perp", "event"]);
    const basket = { ...decision.basket, offeredAt: now - offerLifetimeMs - 1 };
    storage.reserveOffer("expired", basket);
    storage.reserveOffer("called", basket);
    // Expired at exactly the lifetime, the same boundary decideOffer and requote use.
    storage.reserveOffer("edge", { ...basket, offeredAt: now - offerLifetimeMs });
    storage.reserveOffer("live", { ...basket, offeredAt: now - offerLifetimeMs + 1 });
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

    // One key per position: the price offer's asset and direction, and its YES leg's event and outcome.
    const [, yes] = basket.legs;
    if (yes?.kind !== "event") throw new Error("Expected a YES leg");
    expect(storage.history("7")).toContainEqual({
      keys: [{ kind: "price", symbol: "NVDA", direction: "up" }, { kind: "event", eventId: yes.eventId, outcome: "yes" }],
      status: "called", offeredAt: basket.offeredAt,
    });
    expect(db.prepare("SELECT kind, key, side FROM offer_keys WHERE offerId = 'called' ORDER BY rowid").all()).toEqual([
      { kind: "price", key: "NVDA", side: "up" }, { kind: "event", key: yes.eventId, side: "yes" },
    ]);

    storage.sweep(now);
    expect(db.prepare("SELECT messageId FROM messages").all()).toEqual([{ messageId: "2" }]);
    expect(db.prepare("SELECT quote FROM beliefs").get()).toEqual({ quote: belief.quote });
    expect(db.prepare("SELECT id, status FROM offers ORDER BY id").all()).toEqual([
      { id: "called", status: "called" }, { id: "edge", status: "ignored" }, { id: "expired", status: "ignored" },
      { id: "live", status: "open" },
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

it("keeps an event belief and its NO basket losslessly, keyed on event and outcome", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const storage = new BotStorage(db);
    const belief: Belief = {
      kind: "event", id: "event", groupId: "-1", memberId: "7", messageIds: ["1"], quote: "unemployment won't hit 4.2%",
      claim: "The November unemployment rate comes in at 4.2%", stance: "no", topics: ["unemployment", "4.2%"],
      horizon: "week", confidence: "high", tell: null, at: now,
    };
    expect(storage.addBelief(belief, now)).toBe(true);
    const catalog = recordedCatalog().forTime(now);
    // A complete reading: the 4.2% market is exact and every other candidate is partial.
    const relations = retrieveMarkets(belief, catalog.events, now).map(({ marketId }) =>
      ({ marketId, relation: marketId === "POLY-6937485" ? "yes_if_true" as const : "partial" as const }));
    const decision = decideOffer(belief, [], catalog, now, relations);
    if (decision.kind !== "offer") throw new Error(decision.reason);
    storage.reserveOffer("offer", decision.basket);
    expect(storage.basket("offer")).toEqual(decision.basket);
    expect(storage.history("7")).toEqual([
      { keys: [{ kind: "event", eventId: "POLY-1357780", outcome: "no" }], status: "open", offeredAt: now },
    ]);
    const again = decideOffer(belief, storage.history("7"), catalog, now, relations);
    expect(again).toEqual({ kind: "none", reason: "repeat" });
    // Releasing an undelivered offer releases its positions too.
    storage.releaseOffer("offer");
    expect(storage.history("7")).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS count FROM offer_keys").get()).toEqual({ count: 0 });
  } finally {
    db.close();
  }
});

// Schema shipped by 15d6651, before the bot wrote PRAGMA user_version.
const legacySchema = `
  PRAGMA secure_delete = ON;
  CREATE TABLE IF NOT EXISTS messages (
    groupId TEXT NOT NULL, messageId TEXT NOT NULL, memberId TEXT NOT NULL, memberName TEXT NOT NULL,
    text TEXT NOT NULL, at INTEGER NOT NULL, replyTo TEXT, topicId INTEGER,
    PRIMARY KEY (groupId, messageId)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS messages_window ON messages (groupId, at);
  CREATE INDEX IF NOT EXISTS messages_retention ON messages (at);
  CREATE TABLE IF NOT EXISTS beliefs (
    id TEXT PRIMARY KEY, groupId TEXT NOT NULL, memberId TEXT NOT NULL, messageIds TEXT NOT NULL,
    quote TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('price', 'event')),
    subject TEXT, ticker TEXT, assetClass TEXT, direction TEXT, claim TEXT, stance TEXT, topics TEXT,
    horizon TEXT NOT NULL, confidence TEXT NOT NULL, tell TEXT, at INTEGER NOT NULL, createdAt INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS offers (
    id TEXT PRIMARY KEY, beliefId TEXT NOT NULL REFERENCES beliefs(id),
    groupId TEXT NOT NULL, memberId TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('price', 'event')),
    key TEXT NOT NULL, side TEXT NOT NULL,
    offeredAt INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('open', 'called', 'ignored')),
    basket TEXT NOT NULL, messageId TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS offers_member ON offers (memberId);
`;

it.each([0, 1])("migrates the 15d6651 layout at user_version %i", (version) => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(legacySchema);
    db.exec(`PRAGMA user_version = ${version}`);
    db.exec(`
      INSERT INTO beliefs (id, groupId, memberId, messageIds, quote, kind, horizon, confidence, at, createdAt)
        VALUES ('price', '-1', '7', '["1"]', 'nvda is going higher', 'price', 'weeks', 'high', 0, 0),
               ('event', '-1', '7', '["2"]', 'unemployment won''t hit 4.2%', 'event', 'week', 'high', 0, 0);
    `);
    const insert = db.prepare(`
      INSERT INTO offers (id, beliefId, groupId, memberId, kind, key, side, offeredAt, status, basket, messageId)
        VALUES (?, ?, '-1', '7', ?, ?, ?, ?, ?, ?, '123')
    `);
    insert.run("1-price", "price", "price", "NVDA", "up", now, "open", '{"legs":[{"kind":"perp"}]}');
    insert.run("2-event", "event", "event", "POLY-1357780", "no", now, "open", '{"legs":[{"kind":"event"}]}');

    const storage = new BotStorage(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
    expect(db.prepare("SELECT DISTINCT messageId FROM offers").all()).toEqual([{ messageId: "123" }]);
    const history = storage.history("7");
    expect(history).toEqual([
      { keys: [{ kind: "price", symbol: "NVDA", direction: "up" }], status: "open", offeredAt: now },
      { keys: [{ kind: "event", eventId: "POLY-1357780", outcome: "no" }], status: "ignored", offeredAt: now },
    ]);
    const price: Belief = {
      kind: "price", id: "price", groupId: "-1", memberId: "7", messageIds: ["1"],
      quote: "nvda is going higher", subject: "NVIDIA", ticker: "NVDA", assetClass: "equity", direction: "up",
      horizon: "weeks", confidence: "high", tell: null, at: now,
    };
    const event: Belief = {
      kind: "event", id: "event", groupId: "-1", memberId: "7", messageIds: ["2"], quote: "unemployment won't hit 4.2%",
      claim: "The November unemployment rate comes in at 4.2%", stance: "no", topics: ["unemployment", "4.2%"],
      horizon: "week", confidence: "high", tell: null, at: now,
    };
    const member = { id: "7", name: "Sam" };
    const catalog = recordedCatalog().forTime(now);
    const relations = retrieveMarkets(event, catalog.events, now).map(({ marketId }) =>
      ({ marketId, relation: marketId === "POLY-6937485" ? "yes_if_true" as const : "partial" as const }));
    expect(decideOffer(price, history, catalog, now)).toEqual({ kind: "none", reason: "repeat" });
    expect(decideOffer(event, history, catalog, now, relations)).toEqual({ kind: "none", reason: "repeat" });

    const decision = decideOffer(price, [], catalog, now);
    if (decision.kind !== "offer") throw new Error(decision.reason);
    storage.reserveOffer("3-new", decision.basket);
    const reopened = new BotStorage(db);
    const updatedHistory = reopened.history("7");
    expect(updatedHistory.slice(0, 2)).toEqual(history);
    expect(updatedHistory[2]?.status).toBe("open");
    expect(decideOffer(event, updatedHistory, catalog, now, relations))
      .toEqual({ kind: "none", reason: "daily_cap" });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});

it("refuses the older symbol/direction schema without changing it", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(legacySchema.replace("kind TEXT NOT NULL CHECK (kind IN ('price', 'event')),\n    key TEXT NOT NULL, side TEXT NOT NULL,",
      "symbol TEXT NOT NULL, direction TEXT NOT NULL,"));
    expect(() => new BotStorage(db)).toThrow(UnknownBotSchemaError);
    expect(() => new BotStorage(db)).toThrow("Move data/bluff.sqlite aside");
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 0 });
    expect(db.prepare("PRAGMA table_info(offer_keys)").all()).toEqual([]);
  } finally {
    db.close();
  }
});

it("starts a fresh database at v8 and rejects a future version", () => {
  const db = new DatabaseSync(":memory:");
  try {
    new BotStorage(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
    db.exec("PRAGMA user_version = 9");
    expect(() => new BotStorage(db)).toThrow(UnknownBotSchemaError);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 9 });
  } finally {
    db.close();
  }
});

it("migrates v4 to v8, taking a message stored before as not the member's own words", () => {
  const db = new DatabaseSync(":memory:");
  try {
    new BotStorage(db);
    db.exec("DROP TABLE nudges; DROP TABLE asks; ALTER TABLE messages DROP COLUMN original; PRAGMA user_version = 4;");
    db.prepare("INSERT INTO messages (groupId, messageId, memberId, memberName, text, at) VALUES ('-1', '1', '7', 'Sam', 'hi', ?)")
      .run(now);
    const storage = new BotStorage(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
    const window = storage.window("-1", now);
    expect(window.messages.map(({ text }) => text)).toEqual(["hi"]);
    expect([...window.typed]).toEqual([]);
  } finally {
    db.close();
  }
});


it("migrates v2 to v8 with no posted time for earlier cards, which only a direct reply reaches", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(legacySchema);
    new BotStorage(db);
    // Back to the v2 layout, with a posted card.
    db.exec("DROP TABLE nudges; DROP TABLE asks; DROP TABLE reads; ALTER TABLE offers DROP COLUMN postedAt; ALTER TABLE messages DROP COLUMN original; PRAGMA user_version = 2;");
    db.exec(`INSERT INTO beliefs (id, groupId, memberId, messageIds, quote, kind, horizon, confidence, at, createdAt)
      VALUES ('b', '-1', '7', '["1"]', 'nvda is going higher', 'price', 'weeks', 'high', 0, 0);
      INSERT INTO offers (id, beliefId, groupId, memberId, offeredAt, status, basket, messageId)
      VALUES ('o', 'b', '-1', '7', ${now}, 'open', '{"legs":[{"kind":"perp"}]}', '123');`);
    const storage = new BotStorage(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
    expect(db.prepare("SELECT postedAt FROM offers").all()).toEqual([{ postedAt: null }]);
    const call = { messageId: "200", at: now + 1 };
    expect(storage.newestCard("telegram", "-1", call)).toBeUndefined();
    expect(storage.cardForReply("telegram", "-1", "1", call)).toBeUndefined();
    expect(storage.cardForReply("telegram", "-1", "123", call)).toMatchObject({ offerId: "o" });
    new BotStorage(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
  } finally {
    db.close();
  }
});

it("migrates v5 to v8, expiring an open card offered with amounts and leaving the rest", () => {
  const db = new DatabaseSync(":memory:");
  try {
    new BotStorage(db);
    db.exec(`INSERT INTO beliefs (id, groupId, memberId, messageIds, quote, kind, horizon, confidence, at, createdAt)
      VALUES ('b', '-1', '7', '["1"]', 'nvda is going higher', 'price', 'weeks', 'high', 0, 0)`);
    const insert = db.prepare(`INSERT INTO offers (id, beliefId, groupId, memberId, offeredAt, status, basket, messageId, postedAt)
      VALUES (?, 'b', '-1', '7', ?, ?, ?, ?, ?)`);
    // A v5 card's basket carried the budget and maximum loss it was offered at.
    const sized = '{"legs":[{"kind":"perp"}],"budget":"5000000","maxLoss":"5000000"}';
    insert.run("open-sized", now, "open", sized, "1", now);
    insert.run("called-sized", now, "called", sized, "2", now);
    insert.run("open-named", now, "open", '{"legs":[{"kind":"perp"}]}', "3", now);
    db.exec("DROP TABLE nudges; DROP TABLE asks; PRAGMA user_version = 5");
    new BotStorage(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
    expect(db.prepare("SELECT id, status FROM offers ORDER BY id").all()).toEqual([
      { id: "called-sized", status: "called" }, { id: "open-named", status: "open" }, { id: "open-sized", status: "ignored" },
    ]);
  } finally {
    db.close();
  }
});

it("migrates and reopens a live catalog database while rejecting an unknown cache layout", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(legacySchema);
    db.exec(`CREATE TABLE jupiter_catalog_v1 (category TEXT PRIMARY KEY, payload BLOB NOT NULL);
      INSERT INTO jupiter_catalog_v1 VALUES ('crypto', X'01');`);
    new BotStorage(db);
    new BotStorage(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
    expect(db.prepare("SELECT hex(payload) AS payload FROM jupiter_catalog_v1").get()).toEqual({ payload: "01" });
    db.exec("ALTER TABLE jupiter_catalog_v1 ADD COLUMN unknown TEXT");
    expect(() => new BotStorage(db)).toThrow(UnknownBotSchemaError);
  } finally {
    db.close();
  }
});

it("reopens bot storage alongside tabs and migrated wallet archives", () => {
  const db = new DatabaseSync(":memory:");
  try {
    new BotStorage(db);
    const tabs = createTabStore(db);
    const scope = { app: "telegram", groupId: "group" } as const;
    const bill = tabs.createExpense({
      scope, eventId: "bill", payerHandle: "sam", label: "dinner", status: "open", now,
      spec: { kind: "iou", totalCents: 2_000n, debtorHandle: "maya" },
    });
    expect(bill.ok).toBe(true);
    db.exec(`
      CREATE TABLE money_confirmations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, handle TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('basket', 'share')), ref TEXT NOT NULL,
        amount_micros INTEGER NOT NULL, confirmed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE money_reservations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, confirmation_id INTEGER NOT NULL REFERENCES money_confirmations(id),
        amount_micros INTEGER NOT NULL, state TEXT NOT NULL, signature TEXT, reserved_at INTEGER NOT NULL, settled_at INTEGER
      ) STRICT;
      INSERT INTO money_confirmations VALUES (1, 'legacy-event', '+14155552671', 'share', 'old-share', 20000000, 1, 2);
      INSERT INTO money_reservations VALUES (1, 1, 20000000, 'sent', 'old-signature', 1, 2);
    `);
    new WalletStorage(db);

    expect(() => new BotStorage(db)).not.toThrow();
    expect(tabs.getPairBalance(scope, "maya", "sam")?.amountCents).toBe(2_000n);
    expect(db.prepare("SELECT event_id FROM legacy_money_confirmations").get()).toEqual({ event_id: "legacy-event" });
    expect(db.prepare("SELECT signature FROM legacy_money_reservations").get()).toEqual({ signature: "old-signature" });
  } finally {
    db.close();
  }
});

it("migrates v6 to v8 and keeps each how-much line against its card until it ages out", () => {
  const db = new DatabaseSync(":memory:");
  try {
    new BotStorage(db);
    db.exec("DROP TABLE nudges; DROP TABLE asks; PRAGMA user_version = 6");
    const storage = new BotStorage(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
    db.exec(`INSERT INTO beliefs (id, groupId, memberId, messageIds, quote, kind, horizon, confidence, at, createdAt)
      VALUES ('b', '-1', '7', '["1"]', 'nvda is going higher', 'price', 'weeks', 'high', 0, 0);
      INSERT INTO offers (id, beliefId, groupId, memberId, offeredAt, status, basket, messageId, postedAt)
      VALUES ('o', 'b', '-1', '7', ${now}, 'open', '{"legs":[{"kind":"perp"}]}', '200', ${now});`);
    const card = { offerId: "o", offeredAt: now, messageId: "200" };
    storage.recordAsk("-1", "201", { card, verb: "call", keep: "perp" }, now);
    storage.recordAsk("-1", "202", { card, verb: "fade" }, now + 1);
    expect(storage.ask("-1", "201")).toEqual({ card, verb: "call", keep: "perp" });
    expect(storage.ask("-1", "202")).toEqual({ card, verb: "fade" });
    expect(storage.ask("-2", "201")).toBeUndefined();
    expect(storage.ask("-1", "200")).toBeUndefined();
    storage.sweep(now + botConfig.retentionMs + 1);
    expect(storage.ask("-1", "201")).toBeUndefined();
    expect(storage.ask("-1", "202")).toEqual({ card, verb: "fade" });
    new BotStorage(db);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});

it("migrates v7 to v8 and claims one setup nudge per member per group a day", () => {
  const db = new DatabaseSync(":memory:");
  try {
    new BotStorage(db);
    db.exec("DROP TABLE nudges; PRAGMA user_version = 7");
    const storage = new BotStorage(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
    expect(storage.claimNudge("-1", "7", now)).toBe(true);
    expect(storage.claimNudge("-1", "7", now + botConfig.nudgeGapMs - 1)).toBe(false);
    // Another group, or another member, is its own.
    expect(storage.claimNudge("-2", "7", now)).toBe(true);
    expect(storage.claimNudge("-1", "8", now)).toBe(true);
    expect(storage.claimNudge("-1", "7", now + botConfig.nudgeGapMs)).toBe(true);
    // The sweep keeps only nudges from the last nudgeGapMs.
    storage.sweep(now + botConfig.nudgeGapMs);
    expect(db.prepare("SELECT groupId, memberId FROM nudges").all()).toEqual([{ groupId: "-1", memberId: "7" }]);
    new BotStorage(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 8 });
  } finally {
    db.close();
  }
});

describe("which card a call is for", () => {
  function cards(app: "telegram" | "imessage", posted: [string, number][]) {
    const db = new DatabaseSync(":memory:");
    const storage = new BotStorage(db);
    db.exec(`INSERT INTO beliefs (id, groupId, memberId, messageIds, quote, kind, horizon, confidence, at, createdAt)
      VALUES ('b', '-1', '7', '["10"]', 'nvda is going higher', 'price', 'weeks', 'high', 0, 0)`);
    const insert = db.prepare(`INSERT INTO offers (id, beliefId, groupId, memberId, offeredAt, status, basket, messageId, postedAt)
      VALUES (?, 'b', '-1', '7', ?, 'open', '{}', ?, ?)`);
    for (const [messageId, postedAt] of posted) insert.run(`card-${messageId}`, now, messageId, postedAt);
    return { storage, db, newest: (call: { messageId: string; at: number }) => storage.newestCard(app, "-1", call)?.offerId };
  }

  it("orders Telegram cards and calls by message ID, since their timestamps are whole seconds", () => {
    // Two cards posted in the same second; the call between them, in that second too.
    const { newest, storage, db } = cards("telegram", [["100", now], ["102", now]]);
    expect(newest({ messageId: "101", at: now })).toBe("card-100");
    expect(newest({ messageId: "103", at: now })).toBe("card-102");
    expect(newest({ messageId: "99", at: now + 5_000 })).toBeUndefined();
    // A call whose ID can't be ordered matches nothing.
    expect(newest({ messageId: "x", at: now + 5_000 })).toBeUndefined();
    // So does a reply to the take sent before the take's only card.
    db.exec("DELETE FROM offers WHERE id = 'card-102'");
    expect(storage.cardForReply("telegram", "-1", "10", { messageId: "99", at: now + 5_000 })).toBeUndefined();
    expect(storage.cardForReply("telegram", "-1", "10", { messageId: "101", at: now })).toMatchObject({ offerId: "card-100" });
  });

  it("orders iMessage calls by messages.dev's sent time, and declines a call whose order against the newest card is a tie", () => {
    const { newest } = cards("imessage", [["a", now], ["b", now + 1_000]]);
    expect(newest({ messageId: "call", at: now + 1_001 })).toBe("card-b");
    expect(newest({ messageId: "call", at: now + 999 })).toBe("card-a");
    // Exactly when card b was posted: not card a, nothing.
    expect(newest({ messageId: "call", at: now + 1_000 })).toBeUndefined();
  });
});
