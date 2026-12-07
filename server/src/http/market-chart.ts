// Cached historical price series & batch sparklines over Yahoo Finance v8 chart API.
// Never fabricates synthetic candles: when upstream has no data or times out, returns an honest empty series.

export type ChartRange = "1D" | "1W" | "1M" | "3M" | "1Y" | "ALL";

export interface ChartPoint {
  t: number;
  price: number;
}

export interface MarketChartResponse {
  symbol: string;
  range: ChartRange;
  points: ChartPoint[];
  currentPrice: number | null;
  prevClose: number | null;
  changePct: number | null;
  high: number | null;
  low: number | null;
}

export interface SparklineItem {
  prices: number[];
  price: number | null;
  changePct: number | null;
}

export interface MarketSparklinesResponse {
  sparklines: Record<string, SparklineItem>;
}

const VALID_RANGES: readonly ChartRange[] = ["1D", "1W", "1M", "3M", "1Y", "ALL"];

const RANGE_PARAMS: Record<ChartRange, { range: string; interval: string; ttlMs: number }> = {
  "1D": { range: "1d", interval: "15m", ttlMs: 5 * 60_000 },
  "1W": { range: "5d", interval: "1h", ttlMs: 5 * 60_000 },
  "1M": { range: "1mo", interval: "1d", ttlMs: 15 * 60_000 },
  "3M": { range: "3mo", interval: "1d", ttlMs: 15 * 60_000 },
  "1Y": { range: "1y", interval: "1wk", ttlMs: 30 * 60_000 },
  ALL: { range: "5y", interval: "1mo", ttlMs: 60 * 60_000 },
};

const YAHOO_OVERRIDES: Record<string, string> = {
  SOL: "SOL-USD",
  BTC: "BTC-USD",
  ETH: "ETH-USD",
  DOGE: "DOGE-USD",
  AVAX: "AVAX-USD",
  LINK: "LINK-USD",
  JUP: "JUP29210-USD",
  BONK: "BONK-USD",
  KBONK: "BONK-USD",
  WIF: "WIF-USD",
  PYTH: "PYTH-USD",
  RAY: "RAY-USD",
  HNT: "HNT-USD",
  JTO: "JTO-USD",
  SUI: "SUI20947-USD",
  HYPE: "HYPE32196-USD",
  XRP: "XRP-USD",
  ADA: "ADA-USD",
  GOLD: "GC=F",
  XAU: "GC=F",
  XAG: "SI=F",
  SILVER: "SI=F",
  WTI: "CL=F",
  OIL: "CL=F",
  EUR: "EURUSD=X",
  EURUSD: "EURUSD=X",
  GBP: "GBPUSD=X",
  GBPUSD: "GBPUSD=X",
  JPY: "JPY=X",
  USDJPY: "JPY=X",
};

const SYMBOL_RE = /^[A-Za-z0-9._=-]{1,18}$/;
const MAX_CACHE_ENTRIES = 256;
const FETCH_TIMEOUT_MS = 4_500;

export function parseChartRange(raw: string | null): ChartRange {
  const upper = (raw ?? "1M").trim().toUpperCase();
  return (VALID_RANGES as readonly string[]).includes(upper) ? (upper as ChartRange) : "1M";
}

export function yahooTickerFor(symbol: string): string {
  const clean = symbol.trim().replace(/^\$/, "");
  const upper = clean.toUpperCase();
  return YAHOO_OVERRIDES[upper] ?? upper;
}

export function isValidChartSymbol(symbol: string): boolean {
  return SYMBOL_RE.test(symbol.trim());
}

interface CacheEntry {
  expiresAt: number;
  data: MarketChartResponse;
}

export interface MarketChartService {
  chart(symbol: string, range: ChartRange): Promise<MarketChartResponse>;
  sparklines(symbols: readonly string[]): Promise<MarketSparklinesResponse>;
}

export function createMarketChartService(
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): MarketChartService {
  const cache = new Map<string, CacheEntry>();

  function emptyChart(symbol: string, range: ChartRange): MarketChartResponse {
    return { symbol, range, points: [], currentPrice: null, prevClose: null, changePct: null, high: null, low: null };
  }

  function putCache(key: string, data: MarketChartResponse, ttlMs: number): void {
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { expiresAt: now() + ttlMs, data });
  }

  async function chart(rawSymbol: string, range: ChartRange): Promise<MarketChartResponse> {
    const symbol = rawSymbol.trim().toUpperCase();
    if (!isValidChartSymbol(symbol)) return emptyChart(symbol, range);
    const key = `${symbol}:${range}`;
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now()) return hit.data;

    const spec = RANGE_PARAMS[range];
    const ticker = yahooTickerFor(symbol);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=${spec.range}&interval=${spec.interval}`;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      const res = await fetchImpl(url, {
        headers: { "user-agent": "Mozilla/5.0" },
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));
      if (!res.ok) return emptyChart(symbol, range);
      const body = (await res.json()) as {
        chart?: {
          result?: Array<{
            meta?: { regularMarketPrice?: number; chartPreviousClose?: number; previousClose?: number };
            timestamp?: number[];
            indicators?: { quote?: Array<{ close?: Array<number | null> }> };
          }>;
        };
      };
      const result = body.chart?.result?.[0];
      if (!result) return emptyChart(symbol, range);
      const timestamps = result.timestamp ?? [];
      const closes = result.indicators?.quote?.[0]?.close ?? [];
      const points: ChartPoint[] = [];
      for (let i = 0; i < Math.min(timestamps.length, closes.length); i++) {
        const price = closes[i];
        const ts = timestamps[i];
        if (typeof price === "number" && Number.isFinite(price) && price > 0 && typeof ts === "number") {
          points.push({ t: ts * 1_000, price: Number(price.toFixed(price >= 1 ? 4 : 6)) });
        }
      }
      const meta = result.meta ?? {};
      const currentPrice = typeof meta.regularMarketPrice === "number" && Number.isFinite(meta.regularMarketPrice)
        ? meta.regularMarketPrice
        : (points.at(-1)?.price ?? null);
      const prevClose = typeof meta.previousClose === "number" && Number.isFinite(meta.previousClose)
        ? meta.previousClose
        : (typeof meta.chartPreviousClose === "number" && Number.isFinite(meta.chartPreviousClose)
          ? meta.chartPreviousClose
          : (points[0]?.price ?? null));
      // For multi-day ranges use period return from first candle; for 1D use previous close.
      const base = range === "1D" ? prevClose : (points[0]?.price ?? prevClose);
      const changePct = currentPrice != null && base != null && base > 0
        ? Number((((currentPrice - base) / base) * 100).toFixed(2))
        : null;
      const prices = points.map((p) => p.price);
      const high = prices.length > 0 ? Math.max(...prices) : null;
      const low = prices.length > 0 ? Math.min(...prices) : null;

      const data: MarketChartResponse = { symbol, range, points, currentPrice, prevClose, changePct, high, low };
      if (points.length > 0) putCache(key, data, spec.ttlMs);
      return data;
    } catch {
      return emptyChart(symbol, range);
    }
  }

  async function sparklines(symbols: readonly string[]): Promise<MarketSparklinesResponse> {
    const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(isValidChartSymbol))].slice(0, 24);
    const out: Record<string, SparklineItem> = {};
    await Promise.all(unique.map(async (symbol) => {
      const series = await chart(symbol, "1M");
      if (series.points.length >= 2) {
        const prices = series.points.map((p) => p.price);
        const last = prices.at(-1) ?? series.currentPrice;
        const prev = prices.length >= 2 ? prices[prices.length - 2] : series.prevClose;
        const changePct = last != null && prev != null && prev > 0
          ? Number((((last - prev) / prev) * 100).toFixed(2))
          : series.changePct;
        out[symbol] = { prices, price: series.currentPrice ?? last ?? null, changePct };
      }
    }));
    return { sparklines: out };
  }

  return { chart, sparklines };
}
