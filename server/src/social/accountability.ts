// Accountability: every logged belief gets judged against what actually happened, traded or not, and
// a group gets a recap of where it stands. Roasts are Bluff at its bluntest: the member's own words,
// the move in whole percent from code, and the money only if they put some down. Nothing is invented
// and nothing is recorded here: findDueRoasts reports what is due, the caller stores and posts it.
import { formatMoney } from "../basket/money.ts";
import { cleanChatText } from "../basket/render.ts";
import { computeAllTalkBoard } from "./alltalk.ts";
import { computeRivalries } from "./rivalries.ts";
import { computeLeaderboard, evaluateBeliefOutcome, scoring, tradePnl } from "./scores.ts";
import type { BeliefOutcome } from "./scores.ts";
import type { SocialStorage } from "./storage.ts";
import type {
  BeliefSnapshot, CardParticipant, GroupRecap, LeaderboardRow, MemberIdentity, RivalryCard, RoastEvent, TradeRecord,
} from "./types.ts";
import { clip, formatRecap, percentWords, resultWords } from "./voice.ts";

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
 * The line Bluff posts about a belief. Wrong: "sam. you said nvda rips. it's down 8%. good thing you
 * didn't put a dollar on it." When they did, the loss replaces the last line. Right: "sam. fine. you
 * called it. nvda's up 12%, you're up $0.60." Untraded and right still costs them a line: "all talk."
 * A price take whose basket's event leg is still open (`openEventLeg`) gets the move and the basket so
 * far, never a verdict: "sam. nvda's up 12%. event leg's still open, so the basket's up $0.60 so far."
 */
export function roastText(
  snap: BeliefSnapshot, memberName: string, outcome: BeliefOutcome, traded: boolean, pnl: bigint | null, openEventLeg = false,
): string {
  const who = cleanChatText(memberName);
  if (snap.kind === "event") {
    const claim = `"${clip(cleanChatText(snap.claim ?? ""))}"`;
    if (outcome.right) {
      if (!traded) {
        return `${who}. ${claim} resolved ${snap.stance}. you were right, still ${formatMoney(0n)} down. all talk.`;
      }
      const head = `${who}. fine. you called it. ${claim} resolved ${snap.stance}.`;
      return pnl === null ? head : `${head} you're ${resultWords(pnl)}.`;
    }
    const head = `${who}. you said ${claim}. it resolved ${snap.stance === "yes" ? "no" : "yes"}.`;
    if (!traded) return `${head} good thing you didn't put a dollar on it.`;
    return pnl === null ? head : `${head} you're ${resultWords(pnl)}.`;
  }
  const symbol = cleanChatText(snap.symbol ?? "");
  const moved = percentWords(outcome.movePct);
  if (openEventLeg && pnl !== null) {
    const head = outcome.right
      ? `${who}. ${symbol}'s ${moved}.`
      : `${who}. you said ${symbol} ${snap.direction === "down" ? "dumps" : "rips"}. it's ${moved}.`;
    return `${head} event leg's still open, so the basket's ${resultWords(pnl)} so far.`;
  }
  if (outcome.right) {
    const head = `${who}. fine. you called it. ${symbol}'s ${moved}`;
    if (!traded) return `${who}. ${symbol}'s ${moved}. you were right, still ${formatMoney(0n)} down. all talk.`;
    return pnl === null ? `${head}.` : `${head}, you're ${resultWords(pnl)}.`;
  }
  const verb = snap.direction === "down" ? "dumps" : "rips";
  const head = `${who}. you said ${symbol} ${verb}. it's ${moved}.`;
  if (!traded) return `${head} good thing you didn't put a dollar on it.`;
  return pnl === null ? head : `${head} you're ${resultWords(pnl)}.`;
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
