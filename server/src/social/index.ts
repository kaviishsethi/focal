// The social game, as one module: the board, the all talk board, rivalries, the belief check and the
// lines Bluff says. Everything here is deterministic; the caller brings the marks, the resolutions
// and the trades, and gets messages with every number already decided.
export type * from "./types.ts";
export { horizonDeadline, SocialStorage } from "./storage.ts";
export { computeLeaderboard, computeStandings, evaluateBeliefOutcome, hitRatePct, inGroup, scoring, tally, tradePnl } from "./scores.ts";
export type { BeliefOutcome, ScoreInput, StandingsInput } from "./scores.ts";
export { computeAllTalkBoard } from "./alltalk.ts";
export { computeRivalries } from "./rivalries.ts";
export type { RivalryInput } from "./rivalries.ts";
export { buildGroupRecap, findDueRoasts, roastText } from "./accountability.ts";
export type { RecapInput, RoastInput } from "./accountability.ts";
export {
  clip, formatAllTalk, formatLeaderboard, formatPortfolio, formatRecap, formatRivalries, formatRivalryAnnouncement,
  percentWords, resultWords, signedMoney,
} from "./voice.ts";
