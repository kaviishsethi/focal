// A belief-to-portfolio build: a broad investing belief ("AI infrastructure dominates the next 12 months") read into a
// researched multi-asset Solana portfolio. The model only reads and proposes (portfolio/model.ts); code parses the ask
// (constraints.ts), grounds the candidates in the live catalog (themes.ts) and decides the rest (builder.ts): what can
// be held, the allocation, what was left out and why, and the executable Bluff Basket.
import type { Basket, Leg } from "../basket/types.ts";

export type VenueKind = "perp" | "event" | "spot";
export type HoldingSide = "long" | "short" | "yes" | "no";

/**
 * A spot token Bluff could swap into (Workstream A's catalog): code reads only these fields. A token that can't be
 * swapped right now says why in `reason`.
 */
export interface SpotToken {
  symbol: string;
  name: string;
  mint: string;
  tradable: boolean;
  reason?: string;
}

/** The ask beyond the theme, read in code from the person's own words. */
export interface PortfolioConstraints {
  /** The words with the request, count and exclusions taken out ("AI infrastructure"). */
  theme: string;
  /** Holdings asked for, kept to 2..6; undefined when the words name no count. */
  count?: number;
  /** The count as written, before it was kept to 2..6. */
  countAsked?: number;
  /** What the person asked to leave out, as written ("TSLA", "memecoins"). */
  exclusions: string[];
  /** The canonical symbols those exclusions resolve to: never a holding, whatever a model proposes. */
  excludedSymbols: string[];
  /** The exclusion terms that named nothing Bluff knows. */
  unresolvedExclusions: string[];
  /** "no prediction markets", "no bets": no event legs. */
  excludeEvents: boolean;
  /** "no perps", "spot only", "no leverage": only spot/event legs. */
  excludePerps?: boolean;
  /** Bearish/short portfolio direction when the thesis asks to short/fade assets. */
  direction?: "short";
  /** Assets the words name directly, as canonical symbols, in the order said. */
  named: string[];
  /** The ask is only those named assets ("NVDA, AMD and TSM"): no others go in. */
  namedOnly: boolean;
}

/** One holding a proposer (the model or the deterministic engine) put forward, before code checks it. */
export type PortfolioPick =
  | { kind: "asset"; symbol: string; side: "long" | "short"; rationale: string }
  | { kind: "event"; marketId: string; outcome: "yes" | "no"; rationale: string };

export interface PortfolioHolding {
  /** The Phoenix or spot symbol, or the event's Jupiter market ID. */
  symbol: string;
  name: string;
  venueKind: VenueKind;
  side: HoldingSide;
  /** Its share of the portfolio in basis points; every holding's sum to 10,000. */
  targetBps: number;
  /** One plain line on why it fits the belief: no prices, returns, targets or advice. */
  rationale: string;
  /** Its leg on the executable basket; null for a spot holding (swapped outside the basket). */
  leg: Leg | null;
}

export interface PortfolioLeftOut {
  ticker: string;
  name?: string;
  reason: string;
}

export interface PortfolioProposal {
  id: string;
  /** A short title, at most 44 characters. */
  name: string;
  /** The belief as given. */
  thesis: string;
  /** One sentence on the thesis the holdings express. */
  summary: string;
  holdings: PortfolioHolding[];
  leftOut: PortfolioLeftOut[];
  /** What the build looked at, in plain words. */
  coverage: string;
  /** Exclusion terms that couldn't be matched to any asset or group. */
  unresolvedExclusions?: string[];
  /** Asked for more than could be held, or why there is no portfolio, in plain words. */
  shortfall?: string;
  /** The perp and event holdings as one executable basket (each holding its own part); null with fewer than two. */
  basket: Basket | null;
  asOf: number;
  engine: "model" | "deterministic";
}
