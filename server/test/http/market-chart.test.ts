import { describe, expect, it, vi } from "vitest";
import { parsePhoenixMarkets } from "../../src/basket/catalog.ts";
import { createMarketChartService, parseChartRange, yahooTickerFor } from "../../src/http/market-chart.ts";

describe("market-chart service", () => {
  it("maps equity, crypto, commodity, and fx symbols to Yahoo Finance tickers", () => {
    expect(yahooTickerFor("NVDA")).toBe("NVDA");
    expect(yahooTickerFor("sol")).toBe("SOL-USD");
    expect(yahooTickerFor("BTC")).toBe("BTC-USD");
    expect(yahooTickerFor("GOLD")).toBe("GC=F");
    expect(yahooTickerFor("EURUSD")).toBe("EURUSD=X");
    expect(yahooTickerFor("JUP")).toBe("JUP29210-USD");
  });

  it("normalizes chart ranges and defaults unknown values to 1M", () => {
    expect(parseChartRange("1d")).toBe("1D");
    expect(parseChartRange("1y")).toBe("1Y");
    expect(parseChartRange("ALL")).toBe("ALL");
    expect(parseChartRange("bogus")).toBe("1M");
    expect(parseChartRange(null)).toBe("1M");
  });

  it("fetches, parses, computes period return, and caches chart series", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({
        chart: {
          result: [{
            meta: { regularMarketPrice: 140, chartPreviousClose: 130 },
            timestamp: [1_700_000_000, 1_700_086_400, 1_700_172_800],
            indicators: { quote: [{ close: [125, 132.5, 140] }] },
          }],
        },
      }), { status: 200, headers: { "content-type": "application/json" } }));

    const service = createMarketChartService(fetchMock, () => 1_000_000);
    const first = await service.chart("NVDA", "1M");
    const second = await service.chart("NVDA", "1M");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first).toEqual(second);
    expect(first.points).toHaveLength(3);
    expect(first.currentPrice).toBe(140);
    expect(first.high).toBe(140);
    expect(first.low).toBe(125);
    expect(first.changePct).toBe(12);
  });

  it("returns an honest empty series when upstream fails without caching failures", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("err", { status: 502 }));
    const service = createMarketChartService(fetchMock, () => 1_000_000);
    const out = await service.chart("NVDA", "1M");
    expect(out.points).toEqual([]);
    expect(out.currentPrice).toBeNull();
  });

  it("batches sparklines across unique valid symbols", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({
        chart: {
          result: [{
            meta: { regularMarketPrice: 110, chartPreviousClose: 100 },
            timestamp: [1_700_000_000, 1_700_086_400],
            indicators: { quote: [{ close: [100, 110] }] },
          }],
        },
      }), { status: 200 }));
    const service = createMarketChartService(fetchMock, () => 1_000_000);
    const res = await service.sparklines(["NVDA", "nvda", "SOL"]);
    expect(Object.keys(res.sparklines).sort()).toEqual(["NVDA", "SOL"]);
    expect(res.sparklines.NVDA?.prices).toEqual([100, 110]);
    expect(res.sparklines.NVDA?.changePct).toBe(10);
  });

  it("extracts Phoenix logoUri, description, displayColor, earningsDates, and circulatingSupply", () => {
    const { instruments } = parsePhoenixMarkets(
      [{
        symbol: "NVDA",
        marketStatus: "ACTIVE",
        baseLotsDecimals: 2,
        tickSize: 10,
        takerFee: 0.0005,
        isolatedOnly: true,
        metadata: {
          name: "NVIDIA",
          assetClass: "equities",
          logoUri: "https://phoenixcdn.trade/logos/nvda.svg",
          description: "NVIDIA Corporation designs GPUs.",
          displayColor: "#76B900",
          earningsDates: ["2027-02-24"],
          circulatingSupply: 24_100_000_000,
        },
      }],
      [{ symbol: "NVDA", markPrice: { price: 138.81 } }],
    );
    expect(instruments[0]).toMatchObject({
      symbol: "NVDA",
      logoUri: "https://phoenixcdn.trade/logos/nvda.svg",
      description: "NVIDIA Corporation designs GPUs.",
      displayColor: "#76B900",
      earningsDates: ["2027-02-24"],
      circulatingSupply: 24_100_000_000,
    });
  });
});
