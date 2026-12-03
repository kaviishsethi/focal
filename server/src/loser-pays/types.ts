import type { Direction, Outcome } from "../basket/types.ts";

// Loser pays: a bill tied to a market. "if btc's above 100k friday, maya buys dinner $120" is a wager between the
// member who said it and maya; when the market decides it, the loser owes the winner the amount. Money is integer
// micro-USD, the amount in whole cents.

// What decides a wager. Every field is read by code from the chat line or from the card it replies to, never by a model.
// - price_target: a Phoenix mark against a target. above/below are judged on the first mark read at or after the
//   deadline; hit_up/hit_down are true as soon as a mark reaches the target before the deadline, false at it if none did.
// - event_market: a Jupiter event market resolving to `outcome`. Judged on its resolution, whenever that comes.
// - offer_card: a reply to an offer card ("loser pays dinner $80 friday"): the card's perp moving in its direction from
//   `startMark`, the mark when the wager was proposed, judged like above/below at the deadline. True means the
//   believer called it.
export type WagerCondition =
  | { kind: "price_target"; symbol: string; test: "above" | "below" | "hit_up" | "hit_down"; target: bigint }
  | { kind: "event_market"; marketId: string; title: string; outcome: Outcome }
  | { kind: "offer_card"; cardMessageId: string; believerHandle: string; symbol: string; direction: Direction;
      startMark: bigint };

// proposed: Bluff posted (or is about to post) its readback; both parties still to confirm it. active: both confirmed,
// so it's locked and waits on the market. settled: the market decided it; the loser's bill goes out as a 1-to-1 split,
// which the loser still confirms before any USDC moves. cancelled: withdrawn before it locked, or void because the
// market couldn't be read when it mattered. Nobody owes anything on a cancelled wager.
export type WagerStatus = "proposed" | "active" | "settled" | "cancelled";

// withdrawn: a party called it off before it locked. no_price: no mark could be read in the window after the deadline.
export type CancelReason = "withdrawn" | "no_price";

// What the parser reads from one chat line, before anything is stored. The proposer is the line's author.
export interface WagerProposal {
  condition: WagerCondition;
  // End of the named day on Bluff's date clock (America/New_York), in ms. For an event market, its close time.
  deadline: number;
  amount: bigint;
  // What the loser buys ("dinner"), letters only, or null when the line names nothing.
  description: string | null;
  opponentHandle: string;
  // Who pays when the condition comes out true, and when it comes out false: always the two parties, one each.
  ifTrueLoserHandle: string;
  ifFalseLoserHandle: string;
}

export interface LoserPaysWager extends WagerProposal {
  id: string;
  app: string;
  groupId: string;
  status: WagerStatus;
  proposerHandle: string;
  // The member's line the wager was read from. Bluff's readback replies to it.
  sourceMessageId: string;
  // Bluff's readback, once posted. Only a 👍 or a confirm word on this message confirms the wager.
  readbackMessageId: string | null;
  proposerConfirmedAt: number | null;
  opponentConfirmedAt: number | null;
  lockedAt: number | null;
  winnerHandle: string | null;
  loserHandle: string | null;
  // The 1-to-1 split the loser's bill goes out as; set when the wager settles.
  settledSplitId: string | null;
  settledAt: number | null;
  cancelledAt: number | null;
  cancelReason: CancelReason | null;
  createdAt: number;
}

// What the market said when the wager was decided, for the settlement line.
export type WagerObservation =
  | { kind: "price"; symbol: string; mark: bigint }
  | { kind: "event"; result: Outcome };

// A settled wager as a bill: the loser owes the winner `amount`. Phase 2 opens it as a split with id `splitId`, the
// winner as payer and the loser as the only member who owes, and the loser confirms their line before USDC moves.
export interface WagerSettlement {
  wager: LoserPaysWager;
  splitId: string;
  conditionTrue: boolean;
  winnerHandle: string;
  loserHandle: string;
  amount: bigint;
  description: string | null;
  observed: WagerObservation;
}

// Why a line wasn't read as a wager. not_a_wager is silence; the rest fail closed, with nothing proposed.
export type WagerRefusal =
  | "not_a_wager" | "unknown_asset" | "no_market" | "bad_target" | "no_mark" | "already_there" | "no_deadline"
  | "bad_deadline" | "no_opponent" | "unknown_opponent" | "ambiguous_opponent" | "self" | "no_amount" | "bad_amount"
  | "over_limit" | "no_card" | "own_card" | "card_no_leg";

export type WagerParse = { proposal: WagerProposal } | { refusal: WagerRefusal };
