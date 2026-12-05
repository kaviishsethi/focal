// The receipts board: a member's frozen call, graded once by the market's own binary result, and the
// standings built from those graded calls. A forecast is frozen when it is locked (the Telegram side
// does that), never when it is merely a take: a receipt that can't be matched to one event market stays
// an ungraded receipt.
//
// Delivery is an outbox in this database, one row per frozen belief, so a send that fails can be tried
// again only when we know it didn't post. The Bot API has no idempotency key, so an ambiguous send, or
// a send a stopped process left in flight, is never repeated: it may already be in the chat.
//
// The daily board is keyed by group and UTC day. It is built from the same rows as `board` and `recap`
// in the chat, so every number a group sees is the same number, and a missed day is skipped rather than
// replayed.
import type { DatabaseSync } from "node:sqlite";
import { cleanChatText } from "../basket/render.ts";
import { groupApp } from "../bot/group-state.ts";
import { ChatSendError } from "../bot/transport.ts";
import type { ChatApp } from "../wallets/identities.ts";

/** One call frozen at its source: the event market and side a member called, before its cutoff. */
export interface FrozenForecast {
  beliefId: string;
  groupId: string;
  memberId: string;
  marketId: string;
  marketTitle: string;
  side: "yes" | "no";
  cutoffAt: number;
  ruleVersion: 1;
  lockedAt: number;
  messageId: string;
  topicId?: number;
}

/** A frozen call with the market's official binary result. */
export interface ForecastVerdict extends FrozenForecast {
  result: "yes" | "no";
  gradedAt: number;
}

/** The social storage surface this module needs. The social module owns the rows; this only reads them. */
export interface ForecastStore {
  lockForecast(call: FrozenForecast): boolean;
  pendingForecasts(): FrozenForecast[];
  recordVerdict(beliefId: string, result: "yes" | "no", gradedAt: number): boolean;
  forecast(beliefId: string): FrozenForecast | undefined;
  verdict(beliefId: string): ForecastVerdict | undefined;
  verdictsForGroup(groupId: string): ForecastVerdict[];
}

/** A storage that has the frozen-call surface, or undefined when the social game doesn't. */
export function forecastStore(source: unknown): ForecastStore | undefined {
  if (!source || typeof source !== "object") return undefined;
  const candidate = source as Partial<ForecastStore>;
  return typeof candidate.lockForecast === "function"
    && typeof candidate.pendingForecasts === "function"
    && typeof candidate.recordVerdict === "function"
    && typeof candidate.forecast === "function"
    && typeof candidate.verdict === "function"
    && typeof candidate.verdictsForGroup === "function"
    ? candidate as ForecastStore
    : undefined;
}

/** A member's graded record, in the order a receipts board shows it. */
export interface StandingsRow {
  handle: string;
  name: string;
  wins: number;
  losses: number;
  accuracyPct: number | null;
  /** Positive for consecutive wins, negative for consecutive losses. */
  streak: number;
}

export interface NamedMember {
  handle: string;
  name: string;
}

/** The day a board update belongs to, as `YYYY-MM-DD` in UTC. */
export const utcPeriod = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** The instant a UTC day began. */
export const utcDayStart = (at: number): number => Date.parse(`${utcPeriod(at)}T00:00:00.000Z`);

/**
 * The group's receipts standings: every member with a graded call, by wins, then the better record,
 * then the handle. A streak is the run at the newest graded call (positive wins, negative losses).
 */
export function computeStandings(
  verdicts: readonly ForecastVerdict[], members: readonly NamedMember[],
): StandingsRow[] {
  const names = new Map(members.map((member) => [member.handle, member.name]));
  const byMember = new Map<string, ForecastVerdict[]>();
  for (const verdict of verdicts) {
    const list = byMember.get(verdict.memberId);
    if (list) list.push(verdict);
    else byMember.set(verdict.memberId, [verdict]);
  }
  const rows: StandingsRow[] = [];
  for (const [handle, calls] of byMember) {
    calls.sort((a, b) => a.gradedAt === b.gradedAt ? (a.beliefId < b.beliefId ? -1 : a.beliefId > b.beliefId ? 1 : 0) : a.gradedAt - b.gradedAt);
    let wins = 0;
    let losses = 0;
    for (const call of calls) {
      if (call.result === call.side) wins += 1;
      else losses += 1;
    }
    let streak = 0;
    let last: boolean | undefined;
    for (let index = calls.length - 1; index >= 0; index -= 1) {
      const won = calls[index]!.result === calls[index]!.side;
      last ??= won;
      if (won !== last) break;
      streak += won ? 1 : -1;
    }
    rows.push({
      handle,
      name: names.get(handle) ?? handle,
      wins,
      losses,
      accuracyPct: wins + losses === 0 ? null : Math.floor((wins * 100) / (wins + losses)),
      streak,
    });
  }
  return rows.sort((a, b) => b.wins - a.wins || a.losses - b.losses
    || (b.accuracyPct ?? -1) - (a.accuracyPct ?? -1) || (a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0));
}

/** The line a frozen call gets once its market has a result: the stored side and the stored result. */
export function verdictText(
  call: Pick<FrozenForecast, "marketTitle" | "side"> & { memberName: string },
  result: "yes" | "no",
): string {
  const name = cleanChatText(call.memberName) || "someone";
  const title = cleanChatText(call.marketTitle) || "that one";
  return call.side === result
    ? `${name}. you called it. ${title} resolved ${result.toUpperCase()}.`
    : `${name}. you called ${call.side.toUpperCase()}. it resolved ${result.toUpperCase()}.`;
}

function streakWords(streak: number): string {
  return streak > 0 ? `won ${streak}` : streak < 0 ? `lost ${-streak}` : "no streak";
}

function accuracyWords(accuracyPct: number | null): string {
  return accuracyPct === null ? "no graded calls" : `${accuracyPct}% right`;
}

/** One member's line on the receipts board. */
export function standingsLine(row: StandingsRow, rank: number): string {
  return `${rank}. ${cleanChatText(row.name)} ${row.wins}-${row.losses}, ${accuracyWords(row.accuracyPct)}, ${streakWords(row.streak)}`;
}

/** "up 2", "down 1", "new": where this rank stands against the last daily board. */
export function movementWords(previous: number | undefined, rank: number): string | undefined {
  if (previous === undefined) return "new";
  if (previous === rank) return undefined;
  return previous > rank ? `up ${previous - rank}` : `down ${rank - previous}`;
}

/** The board, in one message. */
export function formatStandingsBoard(
  rows: readonly StandingsRow[],
  options: { boardUrl?: string; movements?: ReadonlyMap<string, number>; loss?: string } = {},
): string {
  if (!rows.length) return ["receipts board", "no calls graded yet.", ...options.boardUrl ? [options.boardUrl] : []].join("\n");
  const lines = rows.map((row, index) => {
    const moved = options.movements ? movementWords(options.movements.get(row.handle), index + 1) : undefined;
    return `${standingsLine(row, index + 1)}${moved ? ` (${moved})` : ""}`;
  });
  return ["receipts board", ...lines, ...options.loss ? [options.loss] : [], ...options.boardUrl ? [options.boardUrl] : []].join("\n");
}

/** The recap, same standings rows as the board, with one stored loss when the group has one. */
export function formatStandingsRecap(
  rows: readonly StandingsRow[],
  options: { boardUrl?: string; loss?: string; movements?: ReadonlyMap<string, number> } = {},
): string {
  const lines = rows.length ? rows.map((row, index) => {
    const moved = options.movements ? movementWords(options.movements.get(row.handle), index + 1) : undefined;
    return `${standingsLine(row, index + 1)}${moved ? ` (${moved})` : ""}`;
  }) : ["no calls graded yet."];
  return ["recap", ...lines, ...options.loss ? [options.loss] : [], ...options.boardUrl ? [options.boardUrl] : []].join("\n");
}

/** The newest losing call, as the line the recap says. */
export function oneStoredLoss(
  verdicts: readonly ForecastVerdict[], nameOf: (handle: string) => string,
): string | undefined {
  const lost = [...verdicts].filter((verdict) => verdict.result !== verdict.side)
    .sort((a, b) => b.gradedAt - a.gradedAt || (a.beliefId < b.beliefId ? 1 : -1))[0];
  return lost ? verdictText({ ...lost, memberName: nameOf(lost.memberId) }, lost.result) : undefined;
}

interface DeliveryRow {
  beliefId: string;
  groupId: string;
  sourceMessageId: string;
  topicId: number | undefined;
  text: string;
  result: "yes" | "no";
  gradedAt: number;
  state: "pending" | "sending" | "sent" | "ambiguous" | "failed";
  attempts: number;
  nextAttemptAt: number;
}

interface DigestRow {
  groupId: string;
  period: string;
  text: string;
  ranks: string;
  state: "pending" | "sending" | "sent" | "ambiguous" | "failed";
  attempts: number;
  nextAttemptAt: number;
}

const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value));
const integer = (value: unknown): number => Number(value);
const optionalNumber = (value: unknown): number | undefined =>
  value === null || value === undefined ? undefined : Number(value);

function deliveryRow(row: Record<string, unknown>): DeliveryRow {
  return {
    beliefId: text(row.belief_id), groupId: text(row.group_id), sourceMessageId: text(row.source_message_id),
    topicId: optionalNumber(row.topic_id), text: text(row.text),
    result: row.result === "no" ? "no" : "yes", gradedAt: integer(row.graded_at),
    state: row.state as DeliveryRow["state"], attempts: integer(row.attempts), nextAttemptAt: integer(row.next_attempt_at),
  };
}

function digestRow(row: Record<string, unknown>): DigestRow {
  return {
    groupId: text(row.group_id), period: text(row.period), text: text(row.text), ranks: text(row.ranks),
    state: row.state as DigestRow["state"], attempts: integer(row.attempts), nextAttemptAt: integer(row.next_attempt_at),
  };
}

/** A chat line the outbox can send, through the chat loop's delivery seam. */
export interface DeliveryPoster {
  readonly stopped: boolean;
  deliver(groupId: string, text: string, options: { replyTo?: string; topicId?: number }): Promise<string>;
}

/** The outbox and the last board, in the database the chat already uses. */
export class ForecastDelivery {
  readonly db: DatabaseSync;
  readonly maxAttempts: number;

  constructor(db: DatabaseSync, { maxAttempts = 3 }: { maxAttempts?: number } = {}) {
    this.db = db;
    this.maxAttempts = maxAttempts;
    db.exec(`
      CREATE TABLE IF NOT EXISTS forecast_deliveries (
        belief_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, source_message_id TEXT NOT NULL, topic_id INTEGER,
        text TEXT NOT NULL, result TEXT NOT NULL CHECK (result IN ('yes', 'no')), graded_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'ambiguous', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL, claimed_at INTEGER,
        sent_message_id TEXT, sent_at INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS forecast_deliveries_due ON forecast_deliveries (state, next_attempt_at);
      CREATE TABLE IF NOT EXISTS forecast_digests (
        group_id TEXT NOT NULL, period TEXT NOT NULL, text TEXT NOT NULL, ranks TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'ambiguous', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL, claimed_at INTEGER,
        sent_message_id TEXT, sent_at INTEGER, PRIMARY KEY (group_id, period)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS forecast_digests_due ON forecast_digests (state, next_attempt_at);
      CREATE TABLE IF NOT EXISTS forecast_standings (
        group_id TEXT PRIMARY KEY, period TEXT NOT NULL, ranks TEXT NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
    `);
    // A process that stopped with a send in flight may already have posted it: never send it again.
    this.db.prepare("UPDATE forecast_deliveries SET state = 'ambiguous' WHERE state = 'sending'").run();
    this.db.prepare("UPDATE forecast_digests SET state = 'ambiguous' WHERE state = 'sending'").run();
  }

  /** Queues one graded call's line. A belief queued before keeps its first row. */
  enqueueVerdict(verdict: ForecastVerdict, line: string, at: number): void {
    this.db.prepare(`
      INSERT INTO forecast_deliveries
        (belief_id, group_id, source_message_id, topic_id, text, result, graded_at, state, attempts, next_attempt_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?) ON CONFLICT (belief_id) DO NOTHING
    `).run(verdict.beliefId, verdict.groupId, verdict.messageId, verdict.topicId ?? null, line, verdict.result,
      verdict.gradedAt, at);
  }

  /** The lines ready to try, oldest first. */
  dueVerdicts(at: number): DeliveryRow[] {
    return this.db.prepare(`
      SELECT belief_id, group_id, source_message_id, topic_id, text, result, graded_at, state, attempts, next_attempt_at
      FROM forecast_deliveries WHERE state = 'pending' AND next_attempt_at <= ?
      ORDER BY graded_at, belief_id
    `).all(at).map(deliveryRow);
  }

  /** Claims a line for this process. Only one claim can win, even across processes. */
  claimVerdict(beliefId: string, at: number): DeliveryRow | undefined {
    const changed = this.db.prepare(`
      UPDATE forecast_deliveries SET state = 'sending', claimed_at = ?, attempts = attempts + 1
      WHERE belief_id = ? AND state = 'pending' AND next_attempt_at <= ?
    `).run(at, beliefId, at).changes;
    if (changed !== 1) return undefined;
    const row = this.db.prepare(`
      SELECT belief_id, group_id, source_message_id, topic_id, text, result, graded_at, state, attempts, next_attempt_at
      FROM forecast_deliveries WHERE belief_id = ?
    `).get(beliefId);
    return row ? deliveryRow(row) : undefined;
  }

  sentVerdict(beliefId: string, messageId: string, at: number): void {
    this.db.prepare(`
      UPDATE forecast_deliveries SET state = 'sent', sent_message_id = ?, sent_at = ?, claimed_at = NULL
      WHERE belief_id = ?
    `).run(messageId, at, beliefId);
  }

  /** A failure that proves nothing was posted: try again later, up to the bound. */
  retryVerdict(beliefId: string, at: number): void {
    const row = this.db.prepare("SELECT attempts FROM forecast_deliveries WHERE belief_id = ?").get(beliefId);
    const attempts = row ? integer(row.attempts) : this.maxAttempts;
    if (attempts >= this.maxAttempts) {
      this.failedVerdict(beliefId);
      return;
    }
    this.db.prepare("UPDATE forecast_deliveries SET state = 'pending', next_attempt_at = ?, claimed_at = NULL WHERE belief_id = ?")
      .run(at + backoffMs(attempts), beliefId);
  }

  /** A send that may have posted: never repeated. */
  ambiguousVerdict(beliefId: string): void {
    this.db.prepare("UPDATE forecast_deliveries SET state = 'ambiguous', claimed_at = NULL WHERE belief_id = ?").run(beliefId);
  }

  failedVerdict(beliefId: string): void {
    this.db.prepare("UPDATE forecast_deliveries SET state = 'failed', claimed_at = NULL WHERE belief_id = ?").run(beliefId);
  }

  /** Queues the daily board once for its group and UTC day. */
  enqueueDigest(groupId: string, period: string, line: string, ranks: readonly string[], at: number): void {
    this.db.prepare(`
      INSERT INTO forecast_digests (group_id, period, text, ranks, state, attempts, next_attempt_at)
      VALUES (?, ?, ?, ?, 'pending', 0, ?) ON CONFLICT (group_id, period) DO NOTHING
    `).run(groupId, period, line, JSON.stringify(ranks), at);
  }

  dueDigests(at: number): DigestRow[] {
    return this.db.prepare(`
      SELECT group_id, period, text, ranks, state, attempts, next_attempt_at FROM forecast_digests
      WHERE state = 'pending' AND next_attempt_at <= ? ORDER BY period, group_id
    `).all(at).map(digestRow);
  }

  claimDigest(groupId: string, period: string, at: number): DigestRow | undefined {
    const changed = this.db.prepare(`
      UPDATE forecast_digests SET state = 'sending', claimed_at = ?, attempts = attempts + 1
      WHERE group_id = ? AND period = ? AND state = 'pending' AND next_attempt_at <= ?
    `).run(at, groupId, period, at).changes;
    if (changed !== 1) return undefined;
    const row = this.db.prepare(`
      SELECT group_id, period, text, ranks, state, attempts, next_attempt_at FROM forecast_digests
      WHERE group_id = ? AND period = ?
    `).get(groupId, period);
    return row ? digestRow(row) : undefined;
  }

  /** A posted daily board saves the ranks the next day compares against. */
  sentDigest(groupId: string, period: string, messageId: string, ranks: string, at: number): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`
        UPDATE forecast_digests SET state = 'sent', sent_message_id = ?, sent_at = ?, claimed_at = NULL
        WHERE group_id = ? AND period = ?
      `).run(messageId, at, groupId, period);
      this.db.prepare(`
        INSERT INTO forecast_standings (group_id, period, ranks, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (group_id) DO UPDATE SET period = excluded.period, ranks = excluded.ranks, updated_at = excluded.updated_at
      `).run(groupId, period, ranks, at);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  retryDigest(groupId: string, period: string, at: number): void {
    const row = this.db.prepare("SELECT attempts FROM forecast_digests WHERE group_id = ? AND period = ?").get(groupId, period);
    const attempts = row ? integer(row.attempts) : this.maxAttempts;
    if (attempts >= this.maxAttempts) {
      this.failedDigest(groupId, period);
      return;
    }
    this.db.prepare(`
      UPDATE forecast_digests SET state = 'pending', next_attempt_at = ?, claimed_at = NULL
      WHERE group_id = ? AND period = ?
    `).run(at + backoffMs(attempts), groupId, period);
  }

  ambiguousDigest(groupId: string, period: string): void {
    this.db.prepare("UPDATE forecast_digests SET state = 'ambiguous', claimed_at = NULL WHERE group_id = ? AND period = ?")
      .run(groupId, period);
  }

  failedDigest(groupId: string, period: string): void {
    this.db.prepare("UPDATE forecast_digests SET state = 'failed', claimed_at = NULL WHERE group_id = ? AND period = ?")
      .run(groupId, period);
  }

  /** The rank each member held on the last posted daily board. */
  previousRanks(groupId: string): Map<string, number> | undefined {
    const row = this.db.prepare("SELECT ranks FROM forecast_standings WHERE group_id = ?").get(groupId);
    if (!row) return undefined;
    try {
      const handles = JSON.parse(text(row.ranks)) as unknown;
      if (!Array.isArray(handles)) return undefined;
      return new Map(handles.flatMap((handle, index) => typeof handle === "string" ? [[handle, index + 1] as const] : []));
    } catch {
      return undefined;
    }
  }
}

const backoffMs = (attempts: number): number => attempts <= 1 ? 60_000 : attempts === 2 ? 5 * 60_000 : 15 * 60_000;

/** Sends one due line, or leaves it for the next tick. Never sends a source whose message is gone. */
async function sendVerdict(
  delivery: ForecastDelivery, row: DeliveryRow, poster: DeliveryPoster, logger: Pick<Console, "warn">, at: number,
): Promise<void> {
  const claimed = delivery.claimVerdict(row.beliefId, at);
  if (!claimed) return;
  const source = delivery.db.prepare("SELECT 1 FROM messages WHERE groupId = ? AND messageId = ?")
    .get(claimed.groupId, claimed.sourceMessageId);
  if (!source) {
    // The take it was called on is gone: the grade stands, but there is nowhere to say it.
    delivery.failedVerdict(claimed.beliefId);
    logger.warn("frozen verdict has no source message", { groupId: claimed.groupId, beliefId: claimed.beliefId });
    return;
  }
  try {
    const posted = await poster.deliver(claimed.groupId, claimed.text,
      { replyTo: claimed.sourceMessageId, ...claimed.topicId === undefined ? {} : { topicId: claimed.topicId } });
    if (!posted) throw new ChatSendError(true);
    delivery.sentVerdict(claimed.beliefId, posted, at);
  } catch (error) {
    if (error instanceof ChatSendError && !error.ambiguous) delivery.retryVerdict(claimed.beliefId, at);
    else delivery.ambiguousVerdict(claimed.beliefId);
    logger.warn("frozen verdict not sent", { groupId: claimed.groupId, beliefId: claimed.beliefId });
  }
}

/** Sends every due verdict through its group's poster. Groups without one wait. */
export async function deliverDueVerdicts(
  delivery: ForecastDelivery, posterFor: (app: ChatApp | undefined) => DeliveryPoster | undefined,
  logger: Pick<Console, "warn">, at: number,
): Promise<void> {
  for (const row of delivery.dueVerdicts(at)) {
    const poster = posterFor(groupApp(delivery.db, row.groupId));
    if (!poster || poster.stopped) continue;
    await sendVerdict(delivery, row, poster, logger, at);
  }
}

/** Sends today's daily boards; an older unsent one is dropped, never caught up. */
export async function deliverDueDigests(
  delivery: ForecastDelivery, period: string, posterFor: (app: ChatApp | undefined) => DeliveryPoster | undefined,
  logger: Pick<Console, "warn">, at: number,
): Promise<void> {
  for (const row of delivery.dueDigests(at)) {
    if (row.period !== period) {
      delivery.failedDigest(row.groupId, row.period);
      continue;
    }
    const poster = posterFor(groupApp(delivery.db, row.groupId));
    if (!poster || poster.stopped) continue;
    const claimed = delivery.claimDigest(row.groupId, row.period, at);
    if (!claimed) continue;
    try {
      const posted = await poster.deliver(claimed.groupId, claimed.text, {});
      if (!posted) throw new ChatSendError(true);
      delivery.sentDigest(claimed.groupId, claimed.period, posted, claimed.ranks, at);
    } catch (error) {
      if (error instanceof ChatSendError && !error.ambiguous) delivery.retryDigest(claimed.groupId, claimed.period, at);
      else delivery.ambiguousDigest(claimed.groupId, claimed.period);
      logger.warn("daily standings not sent", { groupId: claimed.groupId, period: claimed.period });
    }
  }
}
