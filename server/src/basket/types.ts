import type { AssetSymbol, config } from "./config.ts";

export type Direction = "up" | "down";
export type Horizon = keyof typeof config.horizons;
export type Confidence = keyof typeof config.confidenceBps;
export type EventKind = "above" | "below" | "close_above" | "close_below" | "hit_up" | "hit_down";

export interface Belief {
  id: string;
  groupId: string;
  memberId: string;
  messageIds: string[];
  quote: string;
  subject: string;
  direction: Direction;
  horizon: Horizon;
  confidence: Confidence;
  tell: string | null;
  at: number;
}

export interface Member {
  id: string;
  name: string;
  maxLossMicro?: bigint;
}

// The history passed to decideOffer is scoped to the Member across groups.
export interface PastOffer {
  symbol: AssetSymbol;
  direction: Direction;
  offeredAt: number;
  status: "open" | "called" | "ignored";
}

export interface PerpMarket {
  symbol: AssetSymbol;
  marketStatus: string;
  baseLotsDecimals: number;
  tickSize: number;
  takerFee: bigint; // Parts per million.
  isolatedOnly: boolean;
  mark: bigint | null;
}

export interface YesAsk {
  price: bigint;
  contractsMicro: bigint;
}

export interface EventMarket {
  marketId: string;
  eventId: string;
  eventTitle: string;
  title: string;
  status: string;
  closesAt: number;
  buyYesPriceUsd: bigint | null;
  sellYesPriceUsd: bigint | null;
  volume: number;
  yesAsks: readonly YesAsk[];
}

export interface Catalog {
  asOf: number;
  perps: readonly PerpMarket[];
  events: readonly EventMarket[];
}

export interface PerpLeg {
  kind: "perp";
  symbol: AssetSymbol;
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
  condition: EventKind;
  marketId: string;
  eventId: string;
  eventTitle: string;
  title: string;
  strike: string;
  description: string;
  outcome: "yes";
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
  symbol: AssetSymbol;
  offeredAt: number;
  legs: readonly Leg[];
  budget: bigint;
  maxLoss: bigint;
}

export interface OfferText {
  chatLines: string[];
  card: { lines: string[]; buttonLabel: "Call" };
}

export type NoOfferReason =
  | "unknown_subject" | "no_market" | "too_small" | "daily_cap" | "repeat" | "stale_prices";

export type OfferDecision =
  | { kind: "offer"; basket: Basket; text: OfferText }
  | { kind: "none"; reason: NoOfferReason };

export type RequoteDecision =
  | { kind: "basket"; basket: Basket }
  | { kind: "none"; reason: "expired" | "stale_prices" | "market_closed" | "price_moved" | "too_small" };
