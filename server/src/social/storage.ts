// The social game's three tables: every logged belief, every fade against a card, and every roast
// already said. Storage reads and writes rows only; what a belief is worth, who is ahead and whether
// it is time to speak all come from the deterministic checks, never from here.
import type { DatabaseSync } from "node:sqlite";
import type { Horizon } from "../basket/types.ts";
import type { BeliefSnapshot, FadeRecord, NewFade, RoastRecord } from "./types.ts";

const hour = 60 * 60 * 1_000;
const day = 24 * hour;

/** How long each horizon gets from the moment the belief was logged. */
const horizonMs: Record<Horizon, number> = {
  today: 12 * hour,
  week: 5 * day,
  weeks: 21 * day,
  months: 60 * day,
  unspecified: 7 * day,
};

const horizons: readonly Horizon[] = ["today", "week", "weeks", "months", "unspecified"];

/** When a belief logged at `at` has to be settled: its horizon, in fixed milliseconds. */
export function horizonDeadline(at: number, horizon: Horizon): number {
  return at + horizonMs[horizon];
}

type Row = Record<string, unknown>;

const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value));
const optionalText = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const integer = (value: unknown): number => Number(value);
const optionalMicros = (value: unknown): bigint | null =>
  value === null || value === undefined ? null : BigInt(value as number | bigint);
const micros = (value: unknown): bigint => BigInt(value as number | bigint);

function horizon(value: unknown): Horizon {
  return horizons.find((known) => known === value) ?? "unspecified";
}

function snapshot(row: Row): BeliefSnapshot {
  return {
    beliefId: text(row.belief_id),
    groupId: text(row.group_id),
    memberId: text(row.member_id),
    kind: row.kind === "event" ? "event" : "price",
    quote: text(row.quote),
    symbol: optionalText(row.symbol),
    direction: row.direction === "up" ? "up" : row.direction === "down" ? "down" : null,
    claim: optionalText(row.claim),
    stance: row.stance === "yes" ? "yes" : row.stance === "no" ? "no" : null,
    marketId: optionalText(row.market_id),
    entryMarkMicros: optionalMicros(row.entry_mark_micros),
    horizon: horizon(row.horizon),
    at: integer(row.at),
    deadlineAt: integer(row.deadline_at),
    called: integer(row.called) === 1,
  };
}

function fade(row: Row): FadeRecord {
  return {
    id: integer(row.id),
    offerId: text(row.offer_id),
    groupId: text(row.group_id),
    handle: text(row.handle),
    confirmationId: integer(row.confirmation_id),
    amountMicros: micros(row.amount_micros),
    at: integer(row.at),
  };
}

function roast(row: Row): RoastRecord {
  return {
    beliefId: text(row.belief_id),
    groupId: text(row.group_id),
    right: integer(row.right) === 1,
    movePct: integer(row.move_pct),
    text: text(row.text),
    postedAt: integer(row.posted_at),
  };
}

const snapshotColumns = `belief_id, group_id, member_id, kind, quote, symbol, direction, claim, stance, market_id,
  entry_mark_micros, horizon, at, deadline_at, called`;

export class SocialStorage {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS belief_snapshots (
        belief_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, member_id TEXT NOT NULL, kind TEXT NOT NULL,
        quote TEXT NOT NULL, symbol TEXT, direction TEXT, claim TEXT, stance TEXT, market_id TEXT,
        entry_mark_micros INTEGER, horizon TEXT NOT NULL, at INTEGER NOT NULL, deadline_at INTEGER NOT NULL,
        called INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS card_fades (
        id INTEGER PRIMARY KEY AUTOINCREMENT, offer_id TEXT NOT NULL, group_id TEXT NOT NULL, handle TEXT NOT NULL,
        confirmation_id INTEGER NOT NULL UNIQUE, amount_micros INTEGER NOT NULL, at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS social_roasts (
        belief_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, right INTEGER NOT NULL CHECK (right IN (0, 1)),
        move_pct INTEGER NOT NULL, text TEXT NOT NULL, posted_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS belief_snapshots_group ON belief_snapshots (group_id, at);
      CREATE INDEX IF NOT EXISTS social_roasts_group ON social_roasts (group_id, posted_at);
    `);
  }

  /** Logs a belief once. A belief already logged is left as it was, so a re-read can't move its entry. */
  recordSnapshot(snap: BeliefSnapshot): boolean {
    return this.db.prepare(`
      INSERT INTO belief_snapshots (${snapshotColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (belief_id) DO NOTHING
    `).run(snap.beliefId, snap.groupId, snap.memberId, snap.kind, snap.quote, snap.symbol, snap.direction,
      snap.claim, snap.stance, snap.marketId, snap.entryMarkMicros, snap.horizon, snap.at, snap.deadlineAt,
      snap.called ? 1 : 0).changes === 1;
  }

  /** Marks a logged belief as called: a basket went on it, so its roast can name the money. */
  markBeliefCalled(beliefId: string): void {
    this.db.prepare("UPDATE belief_snapshots SET called = 1 WHERE belief_id = ?").run(beliefId);
  }

  /** Forgets a logged belief its author walked back, so it's never scored or roasted. */
  removeSnapshot(beliefId: string): void {
    this.db.prepare("DELETE FROM belief_snapshots WHERE belief_id = ?").run(beliefId);
  }

  /** Every belief the group has logged, oldest first. */
  snapshotsForGroup(groupId: string): BeliefSnapshot[] {
    return this.db.prepare(`
      SELECT ${snapshotColumns} FROM belief_snapshots WHERE group_id = ? ORDER BY at, belief_id
    `).all(groupId).map(snapshot);
  }

  /**
   * Every belief not yet roasted that was logged no later than `now`, oldest deadline first. Whether
   * one is due depends on the marks and resolutions the check holds, so it decides, not this query.
   */
  unroastedDueSnapshots(now: number): BeliefSnapshot[] {
    return this.db.prepare(`
      SELECT ${snapshotColumns} FROM belief_snapshots s
      WHERE s.at <= ? AND NOT EXISTS (SELECT 1 FROM social_roasts r WHERE r.belief_id = s.belief_id)
      ORDER BY s.deadline_at, s.at, s.belief_id
    `).all(now).map(snapshot);
  }

  /** Records a fade once, by its confirmation. False when that confirmation already faded something. */
  recordFade(newFade: NewFade): boolean {
    return this.db.prepare(`
      INSERT INTO card_fades (offer_id, group_id, handle, confirmation_id, amount_micros, at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (confirmation_id) DO NOTHING
    `).run(newFade.offerId, newFade.groupId, newFade.handle, newFade.confirmationId, newFade.amountMicros,
      newFade.at).changes === 1;
  }

  /** The fades on one card, oldest first. */
  fadesForOffer(offerId: string): FadeRecord[] {
    return this.db.prepare(`
      SELECT id, offer_id, group_id, handle, confirmation_id, amount_micros, at
      FROM card_fades WHERE offer_id = ? ORDER BY at, id
    `).all(offerId).map(fade);
  }

  /** Every fade in the group, oldest first. */
  fadesForGroup(groupId: string): FadeRecord[] {
    return this.db.prepare(`
      SELECT id, offer_id, group_id, handle, confirmation_id, amount_micros, at
      FROM card_fades WHERE group_id = ? ORDER BY at, id
    `).all(groupId).map(fade);
  }

  /** Whether this money confirmation is a fade's, so it is never mistaken for a call. */
  isFadeConfirmation(confirmationId: number): boolean {
    return this.db.prepare("SELECT 1 FROM card_fades WHERE confirmation_id = ?").get(confirmationId) !== undefined;
  }

  /** Records a roast once per belief. False when that belief already has one. */
  recordRoast(newRoast: RoastRecord): boolean {
    return this.db.prepare(`
      INSERT INTO social_roasts (belief_id, group_id, right, move_pct, text, posted_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (belief_id) DO NOTHING
    `).run(newRoast.beliefId, newRoast.groupId, newRoast.right ? 1 : 0, newRoast.movePct, newRoast.text,
      newRoast.postedAt).changes === 1;
  }

  hasRoast(beliefId: string): boolean {
    return this.db.prepare("SELECT 1 FROM social_roasts WHERE belief_id = ?").get(beliefId) !== undefined;
  }

  /** The group's roasts, most recent first, at most `limit` of them. */
  recentRoasts(groupId: string, limit: number): RoastRecord[] {
    return this.db.prepare(`
      SELECT belief_id, group_id, right, move_pct, text, posted_at FROM social_roasts
      WHERE group_id = ? ORDER BY posted_at DESC, belief_id LIMIT ?
    `).all(groupId, Math.max(0, Math.floor(limit))).map(roast);
  }
}
