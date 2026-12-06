// The social game's tables: every logged belief, every fade against a card, every roast already
// said, and the immutable frozen forecasts and verdicts that drive the walletless accuracy board.
// Storage reads and writes rows only; what a belief is worth, who is ahead and whether it is time
// to speak all come from the deterministic checks, never from here.
import type { DatabaseSync } from "node:sqlite";
import type { Horizon } from "../basket/types.ts";
import type { BeliefSnapshot, FadeRecord, ForecastVerdict, FrozenForecast, NewFade, RoastRecord } from "./types.ts";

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

function frozenForecast(row: Row): FrozenForecast {
  const result: FrozenForecast = {
    beliefId: text(row.belief_id),
    groupId: text(row.group_id),
    memberId: text(row.member_id),
    marketId: text(row.market_id),
    marketTitle: text(row.market_title),
    side: row.side === "no" ? "no" : "yes",
    cutoffAt: integer(row.cutoff_at),
    ruleVersion: 1,
    lockedAt: integer(row.locked_at),
    messageId: text(row.message_id),
  };
  if (row.topic_id !== null && row.topic_id !== undefined) result.topicId = integer(row.topic_id);
  return result;
}

function forecastVerdict(row: Row): ForecastVerdict {
  const forecast = frozenForecast(row);
  const result = row.result === "no" ? "no" : "yes";
  return {
    ...forecast,
    result,
    right: integer(row.right) === 1,
    gradedAt: integer(row.graded_at),
  };
}

const snapshotColumns = `belief_id, group_id, member_id, kind, quote, symbol, direction, claim, stance, market_id,
  entry_mark_micros, horizon, at, deadline_at, called`;

const forecastColumns = `f.belief_id, f.group_id, f.member_id, f.market_id, f.market_title, f.side,
  f.cutoff_at, f.rule_version, f.locked_at, f.message_id, f.topic_id`;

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
      CREATE TABLE IF NOT EXISTS frozen_forecasts (
        belief_id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        market_id TEXT NOT NULL,
        market_title TEXT NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('yes', 'no')),
        cutoff_at INTEGER NOT NULL,
        rule_version INTEGER NOT NULL CHECK (rule_version = 1),
        locked_at INTEGER NOT NULL,
        message_id TEXT NOT NULL,
        topic_id INTEGER,
        CHECK (locked_at < cutoff_at),
        UNIQUE (group_id, member_id, market_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS belief_verdicts (
        belief_id TEXT PRIMARY KEY REFERENCES frozen_forecasts(belief_id),
        result TEXT NOT NULL CHECK (result IN ('yes', 'no')),
        right INTEGER NOT NULL CHECK (right IN (0, 1)),
        graded_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS belief_snapshots_group ON belief_snapshots (group_id, at);
      CREATE INDEX IF NOT EXISTS social_roasts_group ON social_roasts (group_id, posted_at);
      CREATE INDEX IF NOT EXISTS frozen_forecasts_group ON frozen_forecasts (group_id, locked_at);
      CREATE INDEX IF NOT EXISTS belief_verdicts_graded ON belief_verdicts (graded_at, belief_id);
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

  /**
   * Locks a forecast's grading terms once, strictly before market cutoff. Rejects late calls
   * (`lockedAt >= cutoffAt`), duplicate belief IDs, and any second ranked call by the same member on
   * the same market in the same group.
   */
  lockForecast(call: FrozenForecast): boolean {
    if (!call.beliefId || !call.groupId || !call.memberId || !call.marketId || !call.marketTitle || !call.messageId) {
      return false;
    }
    if (call.side !== "yes" && call.side !== "no") return false;
    if (call.ruleVersion !== 1) return false;
    if (!Number.isSafeInteger(call.cutoffAt) || !Number.isSafeInteger(call.lockedAt)) return false;
    if (call.lockedAt >= call.cutoffAt) return false;
    if (call.topicId !== undefined && !Number.isSafeInteger(call.topicId)) return false;
    return this.db.prepare(`
      INSERT INTO frozen_forecasts (
        belief_id, group_id, member_id, market_id, market_title, side, cutoff_at, rule_version, locked_at, message_id, topic_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO NOTHING
    `).run(
      call.beliefId, call.groupId, call.memberId, call.marketId, call.marketTitle, call.side,
      call.cutoffAt, call.ruleVersion, call.lockedAt, call.messageId, call.topicId ?? null,
    ).changes === 1;
  }

  /** Every frozen forecast without a verdict yet, earliest cutoff first. */
  pendingForecasts(): FrozenForecast[] {
    return this.db.prepare(`
      SELECT ${forecastColumns}
      FROM frozen_forecasts f
      WHERE NOT EXISTS (SELECT 1 FROM belief_verdicts v WHERE v.belief_id = f.belief_id)
      ORDER BY f.cutoff_at, f.locked_at, f.belief_id
    `).all().map(frozenForecast);
  }

  /**
   * Records a frozen forecast's immutable verdict once, only at or after cutoff. Returns false if the
   * forecast does not exist, if `gradedAt < cutoffAt`, or if a verdict was already recorded.
   */
  recordVerdict(beliefId: string, result: "yes" | "no", gradedAt: number): boolean {
    if (!beliefId || (result !== "yes" && result !== "no") || !Number.isSafeInteger(gradedAt)) return false;
    return this.db.prepare(`
      INSERT INTO belief_verdicts (belief_id, result, right, graded_at)
      SELECT belief_id, ?, CASE WHEN side = ? THEN 1 ELSE 0 END, ?
      FROM frozen_forecasts
      WHERE belief_id = ? AND ? >= cutoff_at
      ON CONFLICT (belief_id) DO NOTHING
    `).run(result, result, gradedAt, beliefId, gradedAt).changes === 1;
  }

  /** One frozen forecast by belief ID, or undefined when none was locked. */
  forecast(beliefId: string): FrozenForecast | undefined {
    const row = this.db.prepare(`SELECT ${forecastColumns} FROM frozen_forecasts f WHERE f.belief_id = ?`).get(beliefId);
    return row ? frozenForecast(row) : undefined;
  }

  /** Every frozen forecast locked in the group, oldest first. */
  forecastsForGroup(groupId: string): FrozenForecast[] {
    return this.db.prepare(`
      SELECT ${forecastColumns} FROM frozen_forecasts f
      WHERE f.group_id = ? ORDER BY f.locked_at, f.belief_id
    `).all(groupId).map(frozenForecast);
  }

  /** One graded forecast verdict by belief ID, or undefined when ungraded or unknown. */
  verdict(beliefId: string): ForecastVerdict | undefined {
    const row = this.db.prepare(`
      SELECT ${forecastColumns}, v.result, v.right, v.graded_at
      FROM belief_verdicts v JOIN frozen_forecasts f ON f.belief_id = v.belief_id
      WHERE v.belief_id = ?
    `).get(beliefId);
    return row ? forecastVerdict(row) : undefined;
  }

  /** Every graded forecast verdict in the group, oldest grade first. */
  verdictsForGroup(groupId: string): ForecastVerdict[] {
    return this.db.prepare(`
      SELECT ${forecastColumns}, v.result, v.right, v.graded_at
      FROM belief_verdicts v JOIN frozen_forecasts f ON f.belief_id = v.belief_id
      WHERE f.group_id = ? ORDER BY v.graded_at, f.locked_at, f.belief_id
    `).all(groupId).map(forecastVerdict);
  }
}
