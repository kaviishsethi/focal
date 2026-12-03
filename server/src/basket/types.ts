import type { config } from "./config.ts";

export type Direction = "up" | "down";
export type Horizon = keyof typeof config.horizons;
export type Confidence = keyof typeof config.confidenceBps;
export type EventKind = "above" | "below" | "close_above" | "close_below" | "hit_up" | "hit_down";
export type AssetClass = "crypto" | "equity" | "commodity" | "fx";
export type Stance = "yes" | "no";
export type Outcome = "yes" | "no";

interface BeliefBase {
  id: string;
  groupId: string;
  memberId: string;
  messageIds: string[];
  quote: string;
  horizon: Horizon;
  confidence: Confidence;
  tell: string | null;
  at: number;
}

export interface PriceBelief extends BeliefBase {
  kind: "price";
  subject: string;
  ticker: string | null;
  assetClass: AssetClass | "other";
  direction: Direction;
}

// claim and topics are internal: they drive market matching and never appear in chat.
export interface EventBelief extends BeliefBase {
  kind: "event";
  claim: string;
  stance: Stance;
  topics: string[];
}

export type Belief = PriceBelief | EventBelief;

export interface Member {
  id: string;
  name: string;
  maxLossMicro?: bigint;
}

export type OfferKey =
  | { kind: "price"; symbol: string; direction: Direction }
  | { kind: "event"; eventId: string; outcome: Outcome };

// The history passed to decideOffer is scoped to the Member across groups. An offer's keys are its price key, if any,
// and one event key per event leg, whichever kind of basket offered it.
export interface PastOffer {
  keys: readonly OfferKey[];
  offeredAt: number;
  status: "open" | "called" | "ignored";
}

export interface Instrument {
  symbol: string;
  name: string | null;
  assetClass: AssetClass;
}

export interface PerpMarket {
  symbol: string;
  marketStatus: string;
  baseLotsDecimals: number;
  tickSize: number;
  takerFee: bigint; // Parts per million.
  isolatedOnly: boolean;
  mark: bigint | null;
}

export interface Ask {
  price: bigint;
  contractsMicro: bigint;
}

export interface EventMarket {
  marketId: string;
  eventId: string;
  // The venue's event category, e.g. "crypto" or "economics"; null when the venue gave none.
  category: string | null;
  eventTitle: string;
  title: string;
  // The venue's settlement rules (rulesPrimary, then rulesSecondary); null when it gave none.
  rules: string | null;
  rulesPrimary: string | null;
  rulesSecondary: string | null;
  status: string;
  closesAt: number;
  buyYesPriceUsd: bigint | null;
  sellYesPriceUsd: bigint | null;
  buyNoPriceUsd: bigint | null;
  sellNoPriceUsd: bigint | null;
  volume: number;
  yesAsks: readonly Ask[];
  noAsks: readonly Ask[];
}

export interface Catalog {
  asOf: number;
  instruments: readonly Instrument[];
  perps: readonly PerpMarket[];
  events: readonly EventMarket[];
  // Each priced perp symbol's own mark observation time, from Phoenix.
  readonly markTimes?: ReadonlyMap<string, number>;
}

export interface PerpLeg {
  kind: "perp";
  symbol: string;
  side: "long" | "short";
  numBaseLots: bigint;
  priceLimit: bigint;
  mark: bigint;
  notional: bigint;
  feeReserve: bigint;
  collateral: bigint;
  leverage: 1;
  reason: string;
}

export interface EventLeg {
  kind: "event";
  // Set for price templates; null for legs matched to an event belief.
  condition: EventKind | null;
  marketId: string;
  eventId: string;
  eventTitle: string;
  title: string;
  strike: string | null;
  description: string;
  outcome: Outcome;
  // A hash of the market's settlement rules when offered, or null when it gave none; any change is a different bet.
  rulesHash: string | null;
  deposit: bigint;
  averagePrice: bigint;
  estimatedContractsMicro: bigint;
  estimatedPayout: bigint;
  closesAt: number;
  reason: string;
}

export type Leg = PerpLeg | EventLeg;

export interface Basket {
  belief: Belief;
  // The resolved Phoenix instrument for a price belief; null for an event belief.
  instrument: Instrument | null;
  offeredAt: number;
  legs: readonly Leg[];
  budget: bigint;
  maxLoss: bigint;
}

export interface OfferText {
  chatLines: string[];
  card: { lines: string[]; buttonLabel: "Call" };
}

// The model's reading of how a candidate market's YES relates to an event belief's claim.
export type Relation = "yes_if_true" | "no_if_true" | "partial" | "unrelated";

export interface MarketRelation {
  marketId: string;
  relation: Relation;
}

export type NoOfferReason =
  | "unknown_subject" | "no_market" | "no_price" | "too_small" | "daily_cap" | "repeat" | "stale_prices";

export type OfferDecision =
  | { kind: "offer"; basket: Basket; text: OfferText }
  | { kind: "none"; reason: NoOfferReason };

export type RequoteDecision =
  | { kind: "basket"; basket: Basket }
  | {
    kind: "none";
    reason: "expired" | "stale_prices" | "market_closed" | "market_changed" | "price_moved" | "too_small";
  };
