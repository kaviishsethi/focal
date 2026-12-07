import type { config } from "./config.ts";

export type Direction = "up" | "down";
export type Horizon = keyof typeof config.horizons;
export type Confidence = (typeof config.confidences)[number];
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
  logoUri?: string;
  description?: string;
  displayColor?: string;
  earningsDates?: string[];
  circulatingSupply?: number;
}

export interface PerpMarket {
  symbol: string;
  marketStatus: string;
  baseLotsDecimals: number;
  tickSize: number;
  takerFee: bigint; // Parts per million.
  isolatedOnly: boolean;
  /** Phoenix's tier-0 max leverage when reported by the venue; falls back to config.perp.maxLeverage. */
  maxLeverage?: number;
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

/** A curated or verified Solana SPL / Token-2022 token focal buys spot through Jupiter, with its live USD price. */
export interface SpotMarket {
  symbol: string;
  name: string;
  mint: string;
  decimals: number;
  /** Micro-USD per whole token, rounded down; null when no fresh price is known. */
  priceMicros: bigint | null;
  /** Lowercase words that name it ("jito", "jitosol"), its symbol included. */
  aliases: readonly string[];
  /** Asset class ("crypto", "equity", "commodity", "fx"); defaults to "crypto" when omitted. */
  assetClass?: AssetClass;
  /** SPL Token or Token-2022 program ID; defaults to classic SPL Token when omitted. */
  tokenProgram?: string;
  /** Optional icon URL from Jupiter's verified registry. */
  logoUri?: string;
}

export interface Catalog {
  asOf: number;
  instruments: readonly Instrument[];
  perps: readonly PerpMarket[];
  events: readonly EventMarket[];
  /** Spot tokens with their prices; absent where no spot venue is wired (every spot leg is then left out). */
  spots?: readonly SpotMarket[];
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
  leverage: number;
  reason: string;
  // The id of the belief this leg backs in a thesis basket; absent means the basket's primary belief.
  beliefId?: string;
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
  // The id of the belief this leg backs in a thesis basket; absent means the basket's primary belief.
  beliefId?: string;
}

/** A spot buy of a curated SPL token through Jupiter, USDC in: a 1x long that can lose at most what went in. */
export interface SpotLeg {
  kind: "spot";
  symbol: string;
  name: string;
  mint: string;
  decimals: number;
  side: "buy";
  /** The USDC it spends. */
  usdcMicros: bigint;
  /** The token's price it was quoted at, micro-USD per whole token. */
  entryPriceMicros: bigint;
  /** The tokens (base units) usdcMicros buys at entryPriceMicros, rounded down; the swap's quote decides the fill. */
  estimatedTokensAtomic: bigint;
  reason: string;
  // The id of the belief this leg backs in a thesis basket; absent means the basket's primary belief.
  beliefId?: string;
}

export type Leg = PerpLeg | EventLeg | SpotLeg;

// One belief inside a basket, with its resolved Phoenix instrument (null for an event belief, and on a fade).
export interface ThesisPart {
  belief: Belief;
  instrument: Instrument | null;
}

export interface Basket {
  belief: Belief;
  // The resolved Phoenix instrument for a price belief; null for an event belief.
  instrument: Instrument | null;
  offeredAt: number;
  // A card's legs are one perp lot and the event at its minimum order; sizeBasket scales them to a called amount.
  legs: readonly Leg[];
  // A thesis basket: further beliefs said in the same message ("btc rips and fed cuts in dec"), each backed by the
  // legs that name it by beliefId. Absent on a one-belief basket, and on every basket stored before theses existed.
  also?: readonly ThesisPart[];
}

export interface OfferText {
  chatLines: string[];
  card: {
    /** The quote first, then the card's own lines (Telegram's card is a reply that already shows the quote). */
    lines: string[];
    /** The amount the preview line is at, and the card's "call 20" example: $20, or the least call when that's more. */
    amountMicros: bigint;
    /** The leg kind a call can drop on this card ("drop event"), when it has both. */
    drop?: Leg["kind"];
  };
}

// The model's reading of how a candidate market's YES relates to an event belief's claim.
export type Relation = "yes_if_true" | "no_if_true" | "partial" | "unrelated";

export interface MarketRelation {
  marketId: string;
  relation: Relation;
}

export type NoOfferReason =
  | "unknown_subject" | "no_market" | "no_price" | "daily_cap" | "repeat" | "stale_prices";

export type OfferDecision =
  | { kind: "offer"; basket: Basket; text: OfferText }
  | { kind: "none"; reason: NoOfferReason };

export type RequoteDecision =
  | { kind: "basket"; basket: Basket }
  | {
    kind: "none";
    reason: "expired" | "stale_prices" | "market_closed" | "market_changed" | "price_moved";
  };
