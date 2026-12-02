import type { DatabaseSync } from "node:sqlite";
import { config, decideOffer, resolveInstrument, retrieveMarkets } from "../basket/index.ts";
import type { Belief, Catalog, EventMarket } from "../basket/index.ts";
import { rankClaimMarkets, words } from "../basket/claims.ts";
import { rankPriceMarkets } from "../basket/event.ts";
import type { CatalogProvider, PreparedOffer, ReadMarkets } from "../bot/catalog.ts";
import type { VenueOptions } from "./http.ts";
import { JupiterClient } from "./jupiter.ts";
import { PhoenixClient, phoenixMarketIntervalMs, phoenixMarkIntervalMs } from "./phoenix.ts";

const maxMarketRefreshes = 4;
const maxPriceTemplates = 3;

export class LiveCatalogProvider implements CatalogProvider {
  private readonly phoenix: PhoenixClient;
  private readonly jupiter: JupiterClient;
  private readonly now: () => number;
  private readonly warn: NonNullable<VenueOptions["warn"]>;
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private readonly pending = new Set<Promise<void>>();

  constructor(db: DatabaseSync | undefined, options: VenueOptions = {},
    clients = { phoenix: new PhoenixClient(options), jupiter: new JupiterClient(db, options) },
  ) {
    this.phoenix = clients.phoenix;
    this.jupiter = clients.jupiter;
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
    this.schedule(60_000, () => this.jupiter.crawl());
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
    this.jupiter.stop();
    await Promise.all(this.pending);
  }

  forTime(now: number): Catalog {
    return { ...this.phoenix.forTime(now), events: this.jupiter.events() };
  }

  refreshMarkets(marketIds: readonly string[], candidates?: readonly EventMarket[]) {
    return this.jupiter.refreshMarkets(marketIds, candidates);
  }

  async prepareBelief(belief: Belief, readMarkets: ReadMarkets): Promise<PreparedOffer> {
    const cached = this.forTime(this.now());
    const instrument = belief.kind === "price" ? resolveInstrument(belief, cached.instruments) : null;
    const events = belief.kind === "event" ? await this.withSports(belief, cached.events) : cached.events;
    const now = this.now();
    const retrieved = belief.kind === "event" ? retrieveMarkets(belief, events, now) : [];
    const relations = belief.kind === "event" && retrieved.length ? await readMarkets(belief, retrieved, now) : [];
    const ranked = belief.kind === "event"
      ? rankClaimMarkets(belief, retrieved, relations, this.now()).map(({ market }) => market)
      : instrument ? rankPriceMarkets(events, instrument, belief.direction, belief.horizon, now)
        .slice(0, maxPriceTemplates) : [];
    const candidates = ranked.slice(0, maxMarketRefreshes);
    const quotes = await this.refreshMarkets(candidates.map(({ marketId }) => marketId), candidates);

    return (member, history, at) => {
      const phoenix = this.phoenix.forTime(at, instrument?.symbol);
      let asOf = phoenix.asOf;
      // Keep the retrieval universe stable for the basket's complete-reading check. Only fresh
      // quote-time depth can produce a leg, and a refusal invalidates the entire event snapshot.
      const quoted = this.jupiter.refused ? [] : events.map((market) => {
        const quote = quotes.get(market.marketId);
        if (!quote || at - quote.asOf > config.maxCatalogAgeMs) return market;
        asOf = Math.min(asOf, quote.asOf);
        return quote.market;
      });
      return decideOffer(belief, member, history, { ...phoenix, asOf, events: quoted }, at, relations);
    };
  }

  private async withSports(belief: Extract<Belief, { kind: "event" }>, events: readonly EventMarket[]): Promise<readonly EventMarket[]> {
    const sports = this.jupiter.sports();
    if (!sports.length) return events;
    const query = words([belief.claim, ...belief.topics].join(" "));
    const ranked = sports.flatMap((event) => {
      const title = words(event.metadata.title);
      const score = [...query].filter((word) => title.has(word)).length;
      return score ? [{ event, score }] : [];
    }).sort((a, b) => b.score - a.score || a.event.eventId.localeCompare(b.event.eventId));
    const sportsMarkets = await Promise.all(ranked.slice(0, 4).map(({ event }) => this.jupiter.eventMarkets(event)));
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    const combined = [...events, ...sportsMarkets.flat()];
    for (const { marketId } of combined) {
      if (seen.has(marketId)) duplicates.add(marketId);
      seen.add(marketId);
    }
    return combined.filter(({ marketId }) => !duplicates.has(marketId));
  }
}
