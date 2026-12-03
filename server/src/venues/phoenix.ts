import { config, parsePhoenixMarkets } from "../basket/index.ts";
import type { Catalog } from "../basket/index.ts";
import { pathSegment, record, VenueHttp } from "./http.ts";
import type { VenueOptions } from "./http.ts";

export const phoenixMarketIntervalMs = 600_000;
export const phoenixMarkIntervalMs = 15_000;

export interface PhoenixMark {
  symbol: string;
  markPrice: { price: number };
  fetchedAt: number;
  asOf: number;
}

export class PhoenixClient {
  private readonly http: VenueHttp;
  private markets: unknown[] = [];
  private marks = new Map<string, PhoenixMark>();

  constructor(options: VenueOptions = {}) {
    this.http = new VenueHttp("phoenix", "https://perp-api.phoenix.trade", 0, {}, options);
  }

  get refused(): boolean { return this.http.refused; }

  async refreshMarkets(): Promise<void> {
    const body = await this.http.get("/v1/view/exchange/markets");
    if (Array.isArray(body)) this.markets = body;
  }

  async refreshMarks(): Promise<void> {
    const rows = record(await this.http.get("/v1/markets/stats/latest"))?.markets;
    if (!Array.isArray(rows)) return;
    const fetchedAt = this.http.now();
    const marks = new Map<string, PhoenixMark>();
    const seen = new Set<string>();
    for (const row of rows) {
      const stat = record(row);
      if (!stat || typeof stat.symbol !== "string") continue;
      const { symbol, mark_price, timestamp_ms } = stat;
      const timestamp = typeof timestamp_ms === "string" && /^\d+$/.test(timestamp_ms)
        ? Number(timestamp_ms) : timestamp_ms;
      if (seen.has(symbol)) {
        marks.delete(symbol);
        continue;
      }
      seen.add(symbol);
      if (typeof mark_price !== "number" || !Number.isFinite(mark_price) || mark_price <= 0
        || typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || timestamp <= 0) continue;
      marks.set(symbol, { symbol, markPrice: { price: mark_price }, fetchedAt, asOf: Math.min(timestamp, fetchedAt) });
    }
    this.marks = marks;
  }

  mark(symbol: string): PhoenixMark | undefined {
    return this.refused ? undefined : this.marks.get(symbol);
  }

  // `asOf` is the oldest priced mark's observation time; `markTimes` gives each priced symbol's own.
  forTime(now: number, symbol?: string): Pick<Catalog, "instruments" | "perps"> & { asOf: number; markTimes: Map<string, number> } {
    const marks = this.refused ? [] : [...this.marks.values()].filter((mark) => (symbol === undefined || mark.symbol === symbol)
      && now - mark.asOf <= config.maxCatalogAgeMs);
    const { instruments, perps } = parsePhoenixMarkets(this.markets, marks);
    const priced = perps.filter(({ mark }) => mark !== null && mark > 0n);
    const markTimes = new Map(priced.map(({ symbol }) => [symbol, this.marks.get(symbol)!.asOf]));
    return {
      instruments,
      perps: priced,
      asOf: [...markTimes.values()].reduce((oldest, asOf) => Math.min(oldest, asOf), now),
      markTimes,
    };
  }

  orderbook(symbol: string): Promise<unknown> {
    const path = pathSegment(symbol);
    return path ? this.http.get(`/v1/view/orderbook/${path}`) : Promise.resolve(undefined);
  }

  stop(): void { this.http.stop(); }
}
