import type { DatabaseSync } from "node:sqlite";
import { config, decideOffer, resolveInstrument, retrieveMarkets } from "../basket/index.ts";
import type { Belief, Catalog, EventMarket } from "../basket/index.ts";
import { rankClaimMarkets } from "../basket/claims.ts";
import { rankPriceMarkets } from "../basket/event.ts";
import type { CatalogProvider, PreparedOffer, ReadMarkets } from "../bot/catalog.ts";
import type { EventVenue } from "./event-venue.ts";
import type { VenueOptions } from "./http.ts";
import { JupiterClient } from "./jupiter.ts";
import { PhoenixClient, phoenixMarketIntervalMs, phoenixMarkIntervalMs } from "./phoenix.ts";
import { SpotPriceClient, spotPriceIntervalMs } from "./spot.ts";

const maxMarketRefreshes = 4;
const maxPriceTemplates = 3;

/**
 * Phoenix perps, one event venue's markets (Jupiter by default) and, when wired, the curated spot tokens' Jupiter prices,
 * kept fresh for the chat's offers. A spot price that goes stale reads as unpriced (venues/spot.ts), so it never holds
 * back a perp or an event offer.
 */
export class LiveCatalogProvider implements CatalogProvider {
  private readonly phoenix: PhoenixClient;
  private readonly events: EventVenue;
  private readonly spot: SpotPriceClient | undefined;
  private readonly now: () => number;
  private readonly warn: NonNullable<VenueOptions["warn"]>;
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private readonly pending = new Set<Promise<void>>();

  constructor(db: DatabaseSync | undefined, options: VenueOptions = {},
    clients: { phoenix: PhoenixClient; events: EventVenue; spot?: SpotPriceClient } = {
      phoenix: new PhoenixClient(options), events: new JupiterClient(db, options), spot: new SpotPriceClient(options),
    },
  ) {
    this.phoenix = clients.phoenix;
    this.events = clients.events;
    this.spot = clients.spot;
    this.now = options.now ?? Date.now;
    this.warn = options.warn ?? console.warn;
  }

  start(): void {
    if (this.timers.length) return;
    let nextMarkets = 0;
    this.schedule(phoenixMarkIntervalMs, async () => {
      if (this.phoenix.refused) return;
      if (this.now() >= nextMarkets) {
        await this.phoenix.refreshMarkets();
        nextMarkets = this.now() + (this.phoenix.forTime(this.now()).instruments.length ? phoenixMarketIntervalMs : phoenixMarkIntervalMs);
      }
      await this.phoenix.refreshMarks();
    });
    // The client checks each category's own last successful crawl time.
    this.schedule(60_000, () => this.events.crawl());
    const spot = this.spot;
    if (spot) this.schedule(spotPriceIntervalMs, () => spot.refresh());
  }

  private schedule(interval: number, run: () => Promise<void>): void {
    let running: Promise<void> | undefined;
    const tick = () => {
      if (running) return;
      const work = run().catch(() => this.warn("live catalog refresh failed"));
      running = work;
      this.pending.add(work);
      void work.finally(() => {
        this.pending.delete(work);
        running = undefined;
      });
    };
    this.timers.push(setInterval(tick, interval).unref());
    tick();
  }

  async stop(): Promise<void> {
    for (const timer of this.timers.splice(0)) clearInterval(timer);
    this.phoenix.stop();
    this.events.stop();
    this.spot?.stop();
    await Promise.all(this.pending);
  }

  forTime(now: number): Catalog {
    return { ...this.phoenix.forTime(now), events: this.events.events(), ...this.spot ? { spots: this.spot.forTime(now) } : {} };
  }

  refreshMarkets(marketIds: readonly string[], candidates?: readonly EventMarket[]) {
    return this.events.refreshMarkets(marketIds, candidates);
  }

  async prepareBelief(belief: Belief, readMarkets: ReadMarkets): Promise<PreparedOffer> {
    const cached = this.forTime(this.now());
    const instrument = belief.kind === "price" ? resolveInstrument(belief, cached.instruments) : null;
    const events = belief.kind === "event" ? await this.events.claimMarkets(belief) : cached.events;
    const now = this.now();
    const retrieved = belief.kind === "event" ? retrieveMarkets(belief, events, now) : [];
    const relations = belief.kind === "event" && retrieved.length ? await readMarkets(belief, retrieved, now) : [];
    const ranked = belief.kind === "event"
      ? rankClaimMarkets(belief, retrieved, relations, this.now()).map(({ market }) => market)
      : instrument ? rankPriceMarkets(events, instrument, belief.direction, belief.horizon, now, {
        mark: cached.perps.find((perp) => perp.symbol === instrument.symbol)?.mark,
        quote: belief.quote,
      }).slice(0, maxPriceTemplates) : [];
    const candidates = ranked.slice(0, maxMarketRefreshes);
    const quotes = await this.refreshMarkets(candidates.map(({ marketId }) => marketId), candidates);

    return (history, at) => {
      const phoenix = this.phoenix.forTime(at, instrument?.symbol);
      let asOf = phoenix.asOf;
      // Keep the retrieval universe stable for the basket's complete-reading check. Only fresh
      // quote-time depth can produce a leg, and a refusal invalidates the entire event snapshot.
      const quoted = this.events.refused ? [] : events.map((market) => {
        const quote = quotes.get(market.marketId);
        if (!quote || at - quote.asOf > config.maxCatalogAgeMs) return market;
        asOf = Math.min(asOf, quote.asOf);
        return quote.market;
      });
      const spots = this.spot ? { spots: this.spot.forTime(at) } : {};
      return decideOffer(belief, history, { ...phoenix, asOf, events: quoted, ...spots }, at, relations);
    };
  }
}
