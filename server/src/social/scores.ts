// What the group's beliefs and baskets have actually done. Every figure is integer arithmetic: a move
// as a whole percent off the entry mark, a hit rate as a whole percent of the beliefs scored, profit
// as micro-USD. No model and no floating point: the same rows always give the same board.
import type {
  BeliefSnapshot, ForecastVerdict, FrozenForecast, LeaderboardRow, MemberIdentity, StandingRow, TradeRecord,
} from "./types.ts";

export const scoring = {
  /** A belief is settled once it has moved this far from its entry, or its horizon is up. */
  minimumMovePct: 2,
  /** The move that makes a belief worth a roast before its horizon is up. */
  roastMovePct: 10,
} as const;

export interface BeliefOutcome {
  /** Whether the belief is settled yet: moved far enough, or past its deadline. */
  scored: boolean;
  right: boolean;
  /** The signed move in whole percent; 100 or -100 for an event market's resolution. */
  movePct: number;
}

/** A basket's profit: what it is worth (or paid) less what went in. */
export const tradePnl = (trade: TradeRecord): bigint => trade.currentOrProceedsMicros - trade.spentMicros;

/** Whole percent of the beliefs scored that were right, or null before one is scored. */
export function hitRatePct(right: number, scored: number): number | null {
  return scored === 0 ? null : Math.floor((right * 100) / scored);
}

/**
 * How one logged belief turned out. A price belief needs its entry mark and the symbol's mark now;
 * it is scored once it has moved `minimumMovePct` or its deadline has passed, and it is right only
 * if the mark is on the side it named. An event belief is scored only when its market resolves, and
 * it is right when the resolution is the side it took. Null when there is nothing to judge it on.
 *
 * `now` is passed in so the same beliefs score the same way twice; it defaults to the clock.
 */
export function evaluateBeliefOutcome(
  snap: BeliefSnapshot,
  currentMarks: ReadonlyMap<string, bigint>,
  resolvedMarkets: ReadonlyMap<string, "yes" | "no">,
  now: number = Date.now(),
): BeliefOutcome | null {
  if (snap.kind === "event") {
    if (snap.marketId === null || snap.stance === null) return null;
    const resolved = resolvedMarkets.get(snap.marketId);
    if (resolved === undefined) return null;
    const right = resolved === snap.stance;
    return { scored: true, right, movePct: right ? 100 : -100 };
  }
  if (snap.direction === null || snap.symbol === null) return null;
  const entry = snap.entryMarkMicros;
  if (entry === null || entry <= 0n) return null;
  const mark = currentMarks.get(snap.symbol);
  if (mark === undefined || mark <= 0n) return null;
  const change = mark - entry;
  const movePct = Number((change * 100n) / entry);
  const right = snap.direction === "up" ? mark > entry : mark < entry;
  const due = now >= snap.deadlineAt || Math.abs(movePct) >= scoring.minimumMovePct;
  return { scored: due, right, movePct };
}

export interface ScoreInput {
  members: readonly MemberIdentity[];
  trades: readonly TradeRecord[];
  snapshots: readonly BeliefSnapshot[];
  marks: ReadonlyMap<string, bigint>;
  resolvedMarkets: ReadonlyMap<string, "yes" | "no">;
  /** Only members, trades and beliefs in this group, when the lists hold more than one group. */
  groupId?: string;
  /** The clock the deadline check reads; omit for now. */
  now?: number;
}

/** A member's trades and beliefs in the group, when the input is scoped to one group. */
export function inGroup<T extends { groupId: string }>(items: readonly T[], groupId: string | undefined): readonly T[] {
  return groupId === undefined ? items : items.filter((item) => item.groupId === groupId);
}

interface Tally {
  pnl: bigint;
  volume: bigint;
  open: number;
  closed: number;
  wins: number;
  losses: number;
  logged: number;
  scored: number;
  right: number;
}

/** Sums a member's trades and beliefs. Beliefs it can't judge yet count as logged, not scored. */
export function tally(
  handle: string,
  trades: readonly TradeRecord[],
  snapshots: readonly BeliefSnapshot[],
  marks: ReadonlyMap<string, bigint>,
  resolvedMarkets: ReadonlyMap<string, "yes" | "no">,
  now: number,
): Tally {
  const sum: Tally = { pnl: 0n, volume: 0n, open: 0, closed: 0, wins: 0, losses: 0, logged: 0, scored: 0, right: 0 };
  for (const trade of trades) {
    if (trade.handle !== handle) continue;
    const pnl = tradePnl(trade);
    sum.pnl += pnl;
    sum.volume += trade.spentMicros;
    if (!trade.closed) {
      sum.open += 1;
      continue;
    }
    sum.closed += 1;
    if (pnl > 0n) sum.wins += 1;
    else if (pnl < 0n) sum.losses += 1;
  }
  for (const snap of snapshots) {
    if (snap.memberId !== handle) continue;
    sum.logged += 1;
    const outcome = evaluateBeliefOutcome(snap, marks, resolvedMarkets, now);
    if (outcome?.scored !== true) continue;
    sum.scored += 1;
    if (outcome.right) sum.right += 1;
  }
  return sum;
}

/**
 * The group's board: everyone who has traded or logged a belief, ranked. Profit comes first; anyone
 * who put money down sits above the all talk, whatever they made. Equal profit falls to the better
 * hit rate, then the more volume, then the handle, so the order never depends on input order.
 */
export function computeLeaderboard({
  members, trades, snapshots, marks, resolvedMarkets, groupId, now = Date.now(),
}: ScoreInput): LeaderboardRow[] {
  const groupTrades = inGroup(trades, groupId);
  const groupSnapshots = inGroup(snapshots, groupId);
  const rows: LeaderboardRow[] = [];
  for (const { handle, name } of members) {
    const sum = tally(handle, groupTrades, groupSnapshots, marks, resolvedMarkets, now);
    const traded = groupTrades.some((trade) => trade.handle === handle);
    if (!traded && sum.logged === 0) continue;
    rows.push({
      handle,
      name,
      totalPnlMicros: sum.pnl,
      totalVolumeMicros: sum.volume,
      openCount: sum.open,
      closedCount: sum.closed,
      wins: sum.wins,
      losses: sum.losses,
      beliefsLogged: sum.logged,
      beliefsScored: sum.scored,
      beliefsRight: sum.right,
      hitRatePct: hitRatePct(sum.right, sum.scored),
    });
  }
  return rows.sort(compareRows);
}

function compareRows(a: LeaderboardRow, b: LeaderboardRow): number {
  const aTraded = a.totalVolumeMicros > 0n ? 0 : 1;
  const bTraded = b.totalVolumeMicros > 0n ? 0 : 1;
  if (aTraded !== bTraded) return aTraded - bTraded;
  if (a.totalPnlMicros !== b.totalPnlMicros) return a.totalPnlMicros > b.totalPnlMicros ? -1 : 1;
  if (a.hitRatePct !== b.hitRatePct) {
    if (a.hitRatePct === null) return 1;
    if (b.hitRatePct === null) return -1;
    return b.hitRatePct - a.hitRatePct;
  }
  if (a.totalVolumeMicros !== b.totalVolumeMicros) return a.totalVolumeMicros > b.totalVolumeMicros ? -1 : 1;
  return a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0;
}

export interface StandingsInput {
  members: readonly MemberIdentity[];
  verdicts: readonly ForecastVerdict[];
  /** Optional frozen forecasts (including pending ones) so members with ungraded calls sit last. */
  forecasts?: readonly FrozenForecast[];
  groupId?: string;
}

function compareVerdictOrder(a: ForecastVerdict, b: ForecastVerdict): number {
  if (a.gradedAt !== b.gradedAt) return a.gradedAt - b.gradedAt;
  if (a.lockedAt !== b.lockedAt) return a.lockedAt - b.lockedAt;
  return a.beliefId < b.beliefId ? -1 : a.beliefId > b.beliefId ? 1 : 0;
}

function signedStreak(ordered: readonly ForecastVerdict[]): number {
  if (ordered.length === 0) return 0;
  const lastRight = ordered[ordered.length - 1]!.result === ordered[ordered.length - 1]!.side;
  let run = 0;
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const verdict = ordered[i]!;
    if ((verdict.result === verdict.side) !== lastRight) break;
    run += 1;
  }
  return lastRight ? run : -run;
}

function compareStandings(a: StandingRow, b: StandingRow): number {
  const aTotal = a.wins + a.losses;
  const bTotal = b.wins + b.losses;
  if (aTotal === 0 && bTotal > 0) return 1;
  if (aTotal > 0 && bTotal === 0) return -1;
  if (aTotal > 0 && bTotal > 0) {
    const aAcc = BigInt(a.wins) * BigInt(bTotal);
    const bAcc = BigInt(b.wins) * BigInt(aTotal);
    if (aAcc !== bAcc) return bAcc > aAcc ? 1 : -1;
    if (aTotal !== bTotal) return bTotal - aTotal;
  }
  const aName = a.name.toLowerCase();
  const bName = b.name.toLowerCase();
  if (aName !== bName) return aName < bName ? -1 : 1;
  return a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0;
}

/**
 * Walletless forecast accuracy standings: ranked by accuracy DESC, then sample size DESC, then
 * stable name/handle, with ungraded members last. Only frozen forecasts and their immutable
 * verdicts count; trades and historical belief snapshots never move this board.
 */
export function computeStandings({
  members, verdicts, forecasts = [], groupId,
}: StandingsInput): StandingRow[] {
  const groupVerdicts = inGroup(verdicts, groupId);
  const groupForecasts = inGroup(forecasts, groupId);
  const names = new Map(members.map((member) => [member.handle, member.name]));
  const byMember = new Map<string, ForecastVerdict[]>();
  for (const forecast of groupForecasts) {
    if (!byMember.has(forecast.memberId)) byMember.set(forecast.memberId, []);
  }
  for (const verdict of groupVerdicts) {
    const list = byMember.get(verdict.memberId);
    if (list) list.push(verdict);
    else byMember.set(verdict.memberId, [verdict]);
  }
  const rows: StandingRow[] = [];
  for (const [handle, list] of byMember) {
    const ordered = [...list].sort(compareVerdictOrder);
    let wins = 0;
    let losses = 0;
    for (const verdict of ordered) {
      if (verdict.result === verdict.side) wins += 1;
      else losses += 1;
    }
    rows.push({
      handle,
      name: names.get(handle) ?? handle,
      wins,
      losses,
      accuracyPct: hitRatePct(wins, wins + losses),
      streak: signedStreak(ordered),
    });
  }
  return rows.sort(compareStandings);
}
