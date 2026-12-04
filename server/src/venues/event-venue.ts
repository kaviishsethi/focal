// An event venue: where prediction markets are read from. The catalog (venues/catalog.ts) and tracking
// read markets only through this, so another venue plugs in beside Jupiter without the basket engine,
// the chat or tracking knowing which one a market came from. Trading stays with each venue's own
// executor (execution/jupiter.ts): this is the read side only.
import type { EventBelief, EventMarket } from "../basket/index.ts";
import type { MarketState } from "../tracking/value.ts";

export interface MarketQuote {
  market: EventMarket;
  asOf: number;
}

export interface EventVenue {
  /** The venue refused a request (a rate limit, a block): none of its markets is offered until it answers again. */
  readonly refused: boolean;
  /** Every open market from the venue's last crawl. */
  events(): readonly EventMarket[];
  /**
   * The markets an event belief is matched against: the crawl, plus any the venue looks up for this claim alone
   * (Jupiter: sports events, by the words in their titles).
   */
  claimMarkets(belief: EventBelief): Promise<readonly EventMarket[]>;
  /** Fresh quotes, with their order books, for markets still asking what their candidate asked. */
  refreshMarkets(marketIds: readonly string[], candidates?: readonly EventMarket[]): Promise<Map<string, MarketQuote>>;
  /** One market's state for tracking a held leg: open with its quotes, resolved, or unknown. */
  marketState(marketId: string, now: number): Promise<MarketState>;
  /** Refreshes the crawl; the venue paces itself. */
  crawl(): Promise<void>;
  stop(): void;
}
