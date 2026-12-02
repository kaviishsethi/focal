import type { DatabaseSync } from "node:sqlite";
import { deserialize, serialize } from "node:v8";
import { parseJupiterAsks, parseJupiterMarkets } from "../basket/index.ts";
import type { EventMarket } from "../basket/index.ts";
import { pathSegment, record, VenueHttp } from "./http.ts";
import type { SendResult, VenueOptions } from "./http.ts";

export const jupiterCategories = ["crypto", "sports", "politics", "esports", "culture", "economics", "tech", "finance"] as const;
export const jupiterCrawlIntervalMs = 30 * 60_000;
type Category = typeof jupiterCategories[number];

interface EventHeader {
  eventId: string;
  category: string;
  metadata: { title: string };
}

interface Page {
  markets: EventMarket[];
  sportEvents: EventHeader[];
  eventCount: number;
  hasNext: boolean;
}

export interface MarketQuote {
  market: EventMarket;
  asOf: number;
}

const pageSize = 100;
const maxPages = 200;
const maxCategoryBytes = 16 * 1_024 * 1_024;

function eventHeader(value: unknown, category: string): EventHeader | undefined {
  const event = record(value);
  const title = record(event?.metadata)?.title;
  if (typeof event?.eventId !== "string" || typeof title !== "string") return;
  return { eventId: event.eventId, category: typeof event.category === "string" ? event.category : category, metadata: { title } };
}

function parseMarket(header: EventHeader, market: unknown): EventMarket | undefined {
  try {
    return parseJupiterMarkets({ data: [{ ...header, markets: [market] }] }, new Map())[0];
  } catch {
    // The fixture parser validates an entire batch at once. Isolate malformed live rows here.
    return undefined;
  }
}

function parseEventRows(header: EventHeader, rows: unknown): EventMarket[] {
  return Array.isArray(rows) ? rows.flatMap((row) => parseMarket(header, row) ?? []) : [];
}

function parseBook(raw: Record<string, unknown>): ReturnType<typeof parseJupiterAsks> {
  try {
    return parseJupiterAsks(raw);
  } catch {
    // Keep valid levels even if one upstream level is malformed.
    const sides = Object.fromEntries(["yes_dollars", "no_dollars"].map((key) => [
      key, Array.isArray(raw[key]) ? raw[key].filter((level) => {
        try {
          parseJupiterAsks({ [key]: [level] });
          return true;
        } catch {
          return false;
        }
      }) : [],
    ]));
    return parseJupiterAsks(sides);
  }
}

function uniqueMarkets(markets: Iterable<EventMarket>, warn: NonNullable<VenueOptions["warn"]>): EventMarket[] {
  const byId = new Map<string, EventMarket | null>();
  for (const market of markets) {
    const previous = byId.get(market.marketId);
    if (previous) warn(`jupiter market dropped: duplicate marketId ${market.marketId}`);
    byId.set(market.marketId, previous === undefined ? market : null);
  }
  return [...byId.values()].filter((market) => market !== null);
}

interface CategoryCache {
  markets: EventMarket[];
  sportEvents: EventHeader[];
  updatedAt: number;
}

export class JupiterClient {
  private readonly http: VenueHttp;
  private readonly db: DatabaseSync | undefined;
  private readonly warn: NonNullable<VenueOptions["warn"]>;
  private readonly cache = new Map<Category, CategoryCache>();
  private markets: EventMarket[] = [];
  private crawlOffset = 0;

  constructor(db?: DatabaseSync, options: VenueOptions = {}) {
    const key = process.env.JUPITER_API_KEY;
    // The paid tier is unknown. Use a conservative 1 rps with a key.
    this.http = new VenueHttp("jupiter", "https://api.jup.ag/prediction/v1", key ? 1_000 : 2_100,
      key ? { "x-api-key": key } : {}, options);
    this.warn = options.warn ?? console.warn;
    this.db = db;
    if (!db) return;
    db.exec(`CREATE TABLE IF NOT EXISTS jupiter_catalog_v1 (category TEXT PRIMARY KEY, payload BLOB NOT NULL)`);
    const read = db.prepare("SELECT payload FROM jupiter_catalog_v1 WHERE category = ?");
    for (const category of jupiterCategories) {
      const row = read.get(category);
      if (!(row?.payload instanceof Uint8Array)) continue;
      try {
        const cached = deserialize(row.payload) as CategoryCache;
        // Older snapshots joined the two rule fields and cannot supply settlement-rule boundaries.
        if (cached.markets.some((market) => market.rulesPrimary === undefined || market.rulesSecondary === undefined)) continue;
        this.cache.set(category, cached);
      } catch {
        this.warn(`jupiter ${category} cache could not be restored`);
      }
    }
    this.rebuildMarkets();
  }

  private rebuildMarkets(): void {
    this.markets = uniqueMarkets([...this.cache.values()].flatMap(({ markets }) => markets), this.warn);
  }

  get refused(): boolean { return this.http.refused; }

  events(): readonly EventMarket[] { return this.refused ? [] : this.markets; }

  sports(): readonly EventHeader[] { return this.refused ? [] : this.cache.get("sports")?.sportEvents ?? []; }

  async page(category: Category, start = 0): Promise<Page | undefined> {
    const sports = category === "sports";
    const params = new URLSearchParams({
      category, includeMarkets: String(!sports), start: String(start), end: String(start + pageSize),
    });
    const body = record(await this.http.get(`/events?${params}`));
    if (!Array.isArray(body?.data)) return;
    const hasNext = record(body.pagination)?.hasNext;
    if (typeof hasNext !== "boolean") return;
    const page: Page = { eventCount: body.data.length, markets: [], sportEvents: [], hasNext };
    for (const row of body.data) {
      const header = eventHeader(row, category);
      if (!header) continue;
      if (sports) {
        const event = record(row);
        if (event?.isActive !== false) page.sportEvents.push(header);
      } else {
        page.markets.push(...parseEventRows(header, record(row)?.markets));
      }
    }
    return page;
  }

  async crawl(): Promise<void> {
    // Rotate the first category so a repeated failure and global cooldown cannot starve later categories.
    const offset = this.crawlOffset;
    this.crawlOffset = (offset + 1) % jupiterCategories.length;
    for (const category of [...jupiterCategories.slice(offset), ...jupiterCategories.slice(0, offset)]) {
      if (this.refused) return;
      const previous = this.cache.get(category);
      if (previous && this.http.now() - previous.updatedAt < jupiterCrawlIntervalMs) continue;
      const next = await this.crawlCategory(category);
      if (!next) continue;
      const payload = serialize(next);
      if (payload.byteLength > maxCategoryBytes) {
        this.warn(`jupiter ${category} crawl exceeded cache size limit`);
        continue;
      }
      try {
        this.db?.prepare("INSERT OR REPLACE INTO jupiter_catalog_v1 (category, payload) VALUES (?, ?)")
          .run(category, payload);
      } catch {
        this.warn(`jupiter ${category} cache could not be saved`);
      }
      this.cache.set(category, next);
      this.rebuildMarkets();
    }
  }

  private async crawlCategory(category: Category): Promise<CategoryCache | undefined> {
    const markets: EventMarket[] = [];
    const sportEvents = new Map<string, EventHeader>();
    for (let i = 0; i < maxPages; i++) {
      const page = await this.page(category, i * pageSize);
      if (!page) return;
      for (const market of page.markets) {
        if (market.status === "open" && market.closesAt > this.http.now()) markets.push(market);
      }
      for (const event of page.sportEvents) sportEvents.set(event.eventId, event);
      if (!page.hasNext) return { markets, sportEvents: [...sportEvents.values()], updatedAt: this.http.now() };
      if (page.eventCount === 0) return;
    }
    this.warn(`jupiter ${category} crawl exceeded ${maxPages} pages`);
  }

  async eventMarkets(event: EventHeader): Promise<EventMarket[]> {
    const path = pathSegment(event.eventId);
    if (!path) return [];
    const body = record(await this.http.get(`/events/${path}`));
    const header = eventHeader(body, event.category);
    return header?.eventId === event.eventId ? uniqueMarkets(parseEventRows(header, body?.markets), this.warn) : [];
  }

  async refreshMarkets(marketIds: readonly string[], candidates = this.events()): Promise<Map<string, MarketQuote>> {
    const byId = new Map(candidates.map((market) => [market.marketId, market]));
    const quotes = new Map<string, MarketQuote>();
    for (const id of new Set(marketIds)) {
      const candidate = byId.get(id);
      const path = pathSegment(id);
      if (!candidate || !path || this.refused) continue;
      const pricing = record(await this.http.get(`/markets/${path}`));
      const asOf = this.http.now();
      if (pricing?.marketId !== id || pricing.eventId !== candidate.eventId) continue;
      const market = parseMarket({
        eventId: candidate.eventId,
        category: candidate.category ?? "",
        metadata: { title: candidate.eventTitle },
      }, pricing);
      if (!market || market.status !== "open" || market.closesAt <= asOf || market.closesAt !== candidate.closesAt
        || market.title !== candidate.title || market.rulesPrimary !== candidate.rulesPrimary
        || market.rulesSecondary !== candidate.rulesSecondary) continue;
      const book = record(await this.http.get(`/orderbook/${path}`));
      if (!book || (!Array.isArray(book.yes_dollars) && !Array.isArray(book.no_dollars))) continue;
      const asks = parseBook(book);
      quotes.set(id, { market: { ...market, category: candidate.category, yesAsks: asks.yes, noAsks: asks.no }, asOf });
    }
    return this.refused ? new Map() : quotes;
  }

  /** One market's details (GET /markets/{id}), open or not, through the crawl's rate limit. Undefined on any failure. */
  market(marketId: string): Promise<unknown> {
    const path = pathSegment(marketId);
    return path ? this.http.get(`/markets/${path}`) : Promise.resolve(undefined);
  }

  /** A trading call through the same rate limit as the crawl, ahead of it (execution/jupiter.ts). */
  trade(method: "GET" | "POST", path: string, body?: unknown): Promise<SendResult> {
    return this.http.send(method, path, body);
  }

  stop(): void { this.http.stop(); }
}
