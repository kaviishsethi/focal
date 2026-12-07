// The social game's shapes: a logged belief, a trade on a card, the people on one card's two sides,
// and what the deterministic checks report. Nothing here knows where a price came from or how a
// wallet signed: the engine reads these in and hands them back filled in.
import type { Horizon } from "../basket/types.ts";

/** A member as Bluff names them: the handle the chat knows and the name Bluff showed. */
export interface MemberIdentity {
  handle: string;
  name: string;
}

/**
 * One belief as it was logged, whether or not a card was ever posted or called. A price belief names
 * its ticker and the mark when it was logged; an event belief names the market and the side it took.
 */
export interface BeliefSnapshot {
  beliefId: string;
  groupId: string;
  /** The member's id in the group, the same key TradeRecord calls handle. */
  memberId: string;
  kind: "price" | "event";
  quote: string;
  symbol: string | null;
  direction: "up" | "down" | null;
  claim: string | null;
  stance: "yes" | "no" | null;
  marketId: string | null;
  /** The mark the belief was logged at, micro-USD per base unit. */
  entryMarkMicros: bigint | null;
  horizon: Horizon;
  at: number;
  deadlineAt: number;
  /** Whether the member put a basket on it, which makes a roast personal. */
  called: boolean;
}

/**
 * One member's basket on one card. A call backs the card's belief; a fade is the other side of it.
 * `currentOrProceedsMicros` is what it is worth now while open, and what it paid once closed.
 */
/** What one leg of a basket put in: a perp's symbol and side, or an event's market and outcome. */
export interface LegSpend {
  market: string;
  side: "long" | "short" | "yes" | "no" | "buy";
  spentMicros: bigint;
}

export interface TradeRecord {
  groupId: string;
  offerId: string;
  handle: string;
  memberName: string;
  side: "call" | "fade";
  spentMicros: bigint;
  currentOrProceedsMicros: bigint;
  closed: boolean;
  /** What the basket is about: a ticker, or the bet's own words. */
  subject: string;
  at: number;
  /** A paper basket never moved real money. */
  paper?: boolean;
  /** What went into each leg that went in, when it's known. */
  legs?: readonly LegSpend[];
}

/** One member on one card's side, for a head-to-head. */
export interface CardParticipant {
  offerId: string;
  groupId: string;
  handle: string;
  memberName: string;
  role: "call" | "fade";
  amountMicros: bigint;
  currentOrProceedsMicros: bigint;
  pnlMicros: bigint;
  closed: boolean;
}

/** A member's standing: profit on the baskets they held, and how often their beliefs were right. */
export interface LeaderboardRow {
  handle: string;
  name: string;
  totalPnlMicros: bigint;
  totalVolumeMicros: bigint;
  openCount: number;
  closedCount: number;
  wins: number;
  losses: number;
  beliefsLogged: number;
  beliefsScored: number;
  beliefsRight: number;
  /** Whole percent right of the beliefs scored, or null before one is scored. */
  hitRatePct: number | null;
}

/** A member who keeps being right without ever putting money down. */
export interface AllTalkRow {
  handle: string;
  name: string;
  beliefsLogged: number;
  calledCount: number;
  beliefsScored: number;
  beliefsRight: number;
  hitRatePct: number | null;
  latestQuote: string;
  latestAt: number;
}

/** The card one member quoted as a take and another faded. */
export interface RivalryCard {
  offerId: string;
  groupId: string;
  quote: string;
  subject: string;
}

/** A card with at least one caller and one fader, scored as the two sides. */
export interface Rivalry {
  offerId: string;
  groupId: string;
  quote: string;
  subject: string;
  callers: CardParticipant[];
  faders: CardParticipant[];
  callerPnlMicros: bigint;
  faderPnlMicros: bigint;
  leader: "callers" | "faders" | "tied";
  /** Every position on the card is closed, so the rivalry can't change. */
  settled: boolean;
}

/** A belief that is due to be settled, with the line Bluff would post about it. */
export interface RoastEvent {
  beliefId: string;
  groupId: string;
  memberId: string;
  memberName: string;
  quote: string;
  symbolOrClaim: string;
  right: boolean;
  /** The signed move, in whole percent from the entry mark; 100 or -100 for an event. */
  movePct: number;
  traded: boolean;
  pnlMicros: bigint | null;
  /** Every basket behind pnlMicros is paper. */
  paper: boolean;
  text: string;
}

/** A group's standings in one message's worth of lines. */
export interface GroupRecap {
  groupId: string;
  activeBaskets: number;
  totalStakedMicros: bigint;
  netPnlMicros: bigint;
  topCaller: LeaderboardRow | null;
  biggestLoser: LeaderboardRow | null;
  activeRivalries: number;
  allTalkLeader: AllTalkRow | null;
  text: string;
}

/** A fade as stored: the confirmation that made it, and the amount it put down. */
export interface FadeRecord {
  id: number;
  offerId: string;
  groupId: string;
  handle: string;
  /** The money confirmation the fade ran under, unique so a redelivered message can't fade twice. */
  confirmationId: number;
  amountMicros: bigint;
  at: number;
}

export type NewFade = Omit<FadeRecord, "id">;

/** A roast as stored: said once per belief. */
export interface RoastRecord {
  beliefId: string;
  groupId: string;
  right: boolean;
  movePct: number;
  text: string;
  postedAt: number;
}

/**
 * A forecast whose grading terms are frozen strictly before market cutoff. Once locked, neither its
 * side, market, cutoff nor rule version can change, and at most one call per (group, member, market)
 * enters the accuracy standings.
 */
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

/** A frozen forecast's immutable verdict, recorded once after cutoff from the official binary result. */
export interface ForecastVerdict extends FrozenForecast {
  result: "yes" | "no";
  /** Whether the frozen side matched the official result (`result === side`). */
  right: boolean;
  gradedAt: number;
}

/** One member's walletless forecast accuracy standing in a group. */
export interface StandingRow {
  handle: string;
  name: string;
  wins: number;
  losses: number;
  /** Whole percent right of graded forecasts, or null when only pending forecasts exist. */
  accuracyPct: number | null;
  /** Signed current streak from most recent graded verdicts (+N wins, -N losses, 0 when ungraded). */
  streak: number;
}
