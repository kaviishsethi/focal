// Accountability: every logged belief gets judged against what actually happened, traded or not, and
// a group gets a recap of where it stands. A receipt check is plain and by name: what the member
// called, the move in whole percent from code, and the money only if they put some down. Nothing is invented
// and nothing is recorded here: findDueRoasts reports what is due, the caller stores and posts it.
import { cleanChatText } from "../basket/render.ts";
import { computeAllTalkBoard } from "./alltalk.ts";
import { computeRivalries } from "./rivalries.ts";
import { computeLeaderboard, evaluateBeliefOutcome, scoring, tradePnl } from "./scores.ts";
import type { BeliefOutcome } from "./scores.ts";
import type { SocialStorage } from "./storage.ts";
import type {
  BeliefSnapshot, CardParticipant, GroupRecap, LeaderboardRow, MemberIdentity, RivalryCard, RoastEvent, TradeRecord,
} from "./types.ts";
import { clip, formatRecap, percentWords, resultWords, signedMoney } from "./voice.ts";

export interface RoastInput {
  storage: Pick<SocialStorage, "unroastedDueSnapshots">;
  members: readonly MemberIdentity[];
  trades: readonly TradeRecord[];
  marks: ReadonlyMap<string, bigint>;
  resolvedMarkets: ReadonlyMap<string, "yes" | "no">;
  now: number;
  /** Offers whose basket holds a perp beside an event leg not yet resolved: their money isn't a result yet. */
  openEventLegs?: ReadonlySet<string>;
}

/** Whether a trade is a basket on this belief: its subject is the belief's, or names its ticker. */
function belongs(snap: BeliefSnapshot, trade: TradeRecord): boolean {
  if (trade.groupId !== snap.groupId || trade.handle !== snap.memberId) return false;
  const subject = cleanChatText(trade.subject);
  if (subject === "") return false;
  if (snap.kind === "price") {
    const symbol = cleanChatText(snap.symbol ?? "");
    return symbol !== "" && (subject === symbol || subject.includes(symbol));
  }
  // An event's card names the market's words, the belief its own, so either may hold the other. A
  // shorter subject is only trusted from six characters, so a stray word never claims a basket.
  const claim = cleanChatText(snap.claim ?? "");
  if (claim === "") return false;
  if (subject === claim) return true;
  const [shorter, longer] = subject.length <= claim.length ? [subject, claim] : [claim, subject];
  return shorter.length >= 6 && longer.includes(shorter);
}

/**
 * The receipt check focal posts about a belief: who called what, what happened since, and the money only when they put
 * some down. Right on paper: "receipt check — dev called "fed cuts rates in december" (resolved yes, tracked on
 * paper)." Wrong on paper: "receipt check — sam called tsla down; it's up 12% since (unfunded)." With money down:
 * "receipt check — sam called nvda up; it's up 12% since (+$0.60).", or an event's "(resolved no, -$5)." A price take
 * whose basket's event leg is still open (`openEventLeg`) gets the move and the basket so far, never a verdict:
 * "receipt check — sam called nvda up; it's up 12% since. event leg's still open, so the basket's up $0.60 so far."
 */
export function roastText(
  snap: BeliefSnapshot, memberName: string, outcome: BeliefOutcome, traded: boolean, pnl: bigint | null, openEventLeg = false,
): string {
  const who = cleanChatText(memberName);
  // The money ("+$0.60"), or how a take with nothing on it was kept: on paper when right, unfunded when wrong.
  const tail = traded ? (pnl === null ? undefined : signedMoney(pnl)) : outcome.right ? "tracked on paper" : "unfunded";
  if (snap.kind === "event") {
    const claim = `"${clip(cleanChatText(snap.claim ?? ""))}"`;
    const resolved = outcome.right ? snap.stance : snap.stance === "yes" ? "no" : "yes";
    return `receipt check — ${who} called ${snap.stance === "no" ? `no on ${claim}` : claim}`
      + ` (resolved ${resolved}${tail ? `, ${tail}` : ""}).`;
  }
  const symbol = cleanChatText(snap.symbol ?? "");
  const since = `receipt check — ${who} called ${symbol} ${snap.direction === "down" ? "down" : "up"}; it's ${percentWords(outcome.movePct)} since`;
  if (openEventLeg && pnl !== null) return `${since}. event leg's still open, so the basket's ${resultWords(pnl)} so far.`;
  return `${since}${tail ? ` (${tail})` : ""}.`;
}

/**
 * Every unroasted belief that is due and can be judged: a price belief whose horizon is up or which
 * has moved `roastMovePct`, or an event belief whose market resolved. The money is the member's
 * baskets on that subject, when there are any.
 */
export function findDueRoasts({
  storage, members, trades, marks, resolvedMarkets, now, openEventLegs,
}: RoastInput): RoastEvent[] {
  const names = new Map(members.map((member) => [member.handle, member.name]));
  const roasts: RoastEvent[] = [];
  for (const snap of storage.unroastedDueSnapshots(now)) {
    const outcome = evaluateBeliefOutcome(snap, marks, resolvedMarkets, now);
    if (outcome?.scored !== true) continue;
    if (snap.kind === "price" && now < snap.deadlineAt && Math.abs(outcome.movePct) < scoring.roastMovePct) continue;
    const onIt = trades.filter((trade) => belongs(snap, trade));
    const pnl = onIt.length ? onIt.reduce((sum, trade) => sum + tradePnl(trade), 0n) : null;
    const openEventLeg = snap.kind === "price" && onIt.some((trade) => !trade.closed && openEventLegs?.has(trade.offerId) === true);
    const memberName = names.get(snap.memberId) ?? snap.memberId;
    roasts.push({
      beliefId: snap.beliefId,
      groupId: snap.groupId,
      memberId: snap.memberId,
      memberName,
      quote: cleanChatText(snap.quote),
      symbolOrClaim: snap.kind === "price"
        ? cleanChatText(snap.symbol ?? "")
        : clip(cleanChatText(snap.claim ?? "")),
      right: outcome.right,
      movePct: outcome.movePct,
      traded: snap.called,
      pnlMicros: pnl,
      paper: onIt.length > 0 && onIt.every((trade) => trade.paper === true),
      text: roastText(snap, memberName, outcome, snap.called, pnl, openEventLeg),
    });
  }
  return roasts;
}

export interface RecapInput {
  groupId: string;
  members: readonly MemberIdentity[];
  trades: readonly TradeRecord[];
  snapshots: readonly BeliefSnapshot[];
  cards: readonly RivalryCard[];
  participants: readonly CardParticipant[];
  marks: ReadonlyMap<string, bigint>;
  resolvedMarkets: ReadonlyMap<string, "yes" | "no">;
  /** The clock the deadline check reads; omit for now. */
  now?: number;
}

/**
 * A group's standing in one message: how many baskets are live, what's in them and where they stand,
 * what closed ones made, the best and worst, live rivalries, and the loudest member who never paid for it.
 */
export function buildGroupRecap({
  groupId, members, trades, snapshots, cards, participants, marks, resolvedMarkets, now = Date.now(),
}: RecapInput): GroupRecap {
  const score = { members, trades, snapshots, marks, resolvedMarkets, groupId, now };
  const leaderboard = computeLeaderboard(score);
  const allTalk = computeAllTalkBoard(score);
  const groupTrades = trades.filter((trade) => trade.groupId === groupId);
  const rivalries = computeRivalries({
    cards: cards.filter((card) => card.groupId === groupId),
    participants: participants.filter((participant) => participant.groupId === groupId),
  });
  const callers = leaderboard.filter((row) => row.totalVolumeMicros > 0n);
  const biggestLoser = callers
    .filter((row) => row.totalPnlMicros < 0n)
    .reduce<LeaderboardRow | null>((worst, row) => (!worst || row.totalPnlMicros < worst.totalPnlMicros ? row : worst), null);
  // "3 baskets live, $49.84 in" is what's live now: the stake and the result on open baskets only.
  // Closed ones get their own line, what they made or lost.
  const open = groupTrades.filter((trade) => !trade.closed);
  const closed = groupTrades.filter((trade) => trade.closed);
  const recap: GroupRecap = {
    groupId,
    activeBaskets: open.length,
    totalStakedMicros: open.reduce((sum, trade) => sum + trade.spentMicros, 0n),
    netPnlMicros: open.reduce((sum, trade) => sum + tradePnl(trade), 0n),
    topCaller: callers[0] ?? null,
    biggestLoser,
    activeRivalries: rivalries.filter((rivalry) => !rivalry.settled).length,
    allTalkLeader: allTalk[0] ?? null,
    text: "",
  };
  const closedResult = closed.length
    ? { count: closed.length, pnlMicros: closed.reduce((sum, trade) => sum + tradePnl(trade), 0n) }
    : undefined;
  return { ...recap, text: formatRecap(recap, closedResult) };
}
