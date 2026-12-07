// Dev-only dashboard and market mock responses for local UI preview (`FOCAL_MOCK=1 npm run dev` with ?mock=returning).
// Never imported in production builds.
import type {
  ChartRange,
  DashboardAgentsResponse,
  DashboardSummaryResponse,
  LiveMarketsResponse,
  MarketChartResponse,
  MarketSparklinesResponse,
  PortfolioBuildResponse,
} from "../src/public-api.ts";

function series(base: number, drift: number, n = 36): number[] {
  let v = base;
  const pts: number[] = [];
  for (let i = 0; i < n; i++) {
    v = v * (1 + drift / n + Math.sin(i * 0.7) * 0.012 + Math.cos(i * 1.3) * 0.006);
    pts.push(Number(v.toFixed(2)));
  }
  return pts;
}

export function mockDashboardRoute(method: string, path: string, search: string): { status: number; body: unknown } | null {
  const now = Date.now();
  const day = 86_400_000;

  if (method === "GET" && path === "/api/dashboard/summary") {
    const body: DashboardSummaryResponse = {
      mode: "live",
      member: {
        displayName: "sam",
        walletAddress: "BG1Ch1rkDv6473VC31HRJFg7zzfAGvsMGvMnHnAXJK1b",
        signer: "active",
        paused: false,
        balanceUsd: 1482.5,
        connectedSources: ["imessage", "telegram"],
      },
      metrics: {
        totalDeployedUsd: 1850.0,
        totalEquityUsd: 3674.85,
        unrealizedPnlUsd: 248.35,
        realizedPnlUsd: 94.0,
        netPnlUsd: 342.35,
        pnlDirection: "up",
        openCount: 3,
        closedCount: 5,
        hitRatePct: 72,
        beliefsLogged: 18,
        allTalkCount: 2,
      },
      positions: [
        {
          id: "pos-1",
          offerId: "card-ai",
          cardOfferId: "card-ai",
          side: "call",
          source: "imessage",
          groupId: "dm-sam",
          groupLabel: "DM",
          quote: "rate cuts send money back into ai and crypto this year, no memes",
          authorName: "sam",
          openedAt: now - 4 * day,
          amountUsd: 1000,
          currentValueUsd: 1184.2,
          pnlUsd: 184.2,
          pnlPct: 18.4,
          pnlDirection: "up",
          legs: [
            { kind: "perp", label: "long nvda", symbol: "NVDA", side: "long", reason: "Core AI compute leader.", spendUsd: 500, entryLabel: "$178.40", markLabel: "$199.80", pnlUsd: 112.1 },
            { kind: "spot", label: "hold sol", symbol: "SOL", side: "long", reason: "Solana execution layer.", spendUsd: 300, entryLabel: "$162.10", markLabel: "$184.60", pnlUsd: 49.6 },
            { kind: "spot", label: "hold jup", symbol: "JUP", side: "long", reason: "Solana liquidity router.", spendUsd: 200, entryLabel: "$0.84", markLabel: "$0.94", pnlUsd: 22.5 },
          ],
          payoff: { totalCostUsd: 1000, maxLossUsd: 1000, scenarios: [], curve: { kind: "moves", points: [{ movePct: -40, pnlUsd: -400 }, { movePct: 0, pnlUsd: 0 }, { movePct: 20, pnlUsd: 200 }, { movePct: 60, pnlUsd: 600 }] } },
          receiptId: "rcpt-ai",
          explorerUrl: "https://solscan.io/tx/5abc123",
        },
        {
          id: "pos-2",
          offerId: "card-fed",
          cardOfferId: "card-fed",
          side: "call",
          source: "imessage",
          groupId: "group-1",
          groupLabel: "founders",
          quote: "fed cuts 25bps in december",
          authorName: "sam",
          openedAt: now - 2 * day,
          amountUsd: 350,
          currentValueUsd: 438.9,
          pnlUsd: 88.9,
          pnlPct: 25.4,
          pnlDirection: "up",
          legs: [
            { kind: "event", label: "yes on fed cuts in December", symbol: "FED-DEC", side: "yes", reason: "Pays $1 per contract if cut passes.", spendUsd: 350, entryLabel: "54¢", markLabel: "68¢", pnlUsd: 88.9 },
          ],
          payoff: { totalCostUsd: 350, maxLossUsd: 350, scenarios: [], curve: { kind: "binary", rightUsd: 298, wrongUsd: -350 } },
          receiptId: "rcpt-fed",
          explorerUrl: "https://solscan.io/tx/5def456",
        },
        {
          id: "pos-3",
          offerId: "card-tsla",
          cardOfferId: "card-tsla",
          side: "fade",
          source: "telegram",
          groupId: "dm-sam",
          groupLabel: "DM",
          quote: "tsla margins stay compressed into q1",
          authorName: "sam",
          openedAt: now - day,
          amountUsd: 500,
          currentValueUsd: 475.25,
          pnlUsd: -24.75,
          pnlPct: -4.95,
          pnlDirection: "down",
          legs: [
            { kind: "perp", label: "short tsla", symbol: "TSLA", side: "short", reason: "1x isolated short.", spendUsd: 500, entryLabel: "$242.00", markLabel: "$253.98", pnlUsd: -24.75 },
          ],
          payoff: { totalCostUsd: 500, maxLossUsd: 500, scenarios: [], curve: { kind: "moves", points: [{ movePct: -40, pnlUsd: 200 }, { movePct: 0, pnlUsd: 0 }, { movePct: 40, pnlUsd: -200 }] } },
          receiptId: "rcpt-tsla",
          explorerUrl: null,
        },
      ],
      openCards: [
        {
          offerId: "card-sol-250",
          source: "imessage",
          groupId: "group-1",
          groupLabel: "founders",
          quote: "sol clears 220 before year end",
          authorName: "maya",
          legs: [
            { kind: "perp", label: "long sol", symbol: "SOL", side: "long", reason: "Gains as SOL climbs." },
            { kind: "event", label: "yes on sol above $220 dec 31", symbol: "SOL-220", side: "yes", reason: "Pays $1 above $220." },
          ],
          minCallUsd: 10,
          previewUsd: 25,
          payoff: { totalCostUsd: 25, maxLossUsd: 25, scenarios: [], curve: { kind: "moves", points: [{ movePct: -40, pnlUsd: -14 }, { movePct: 0, pnlUsd: -6 }, { movePct: 30, pnlUsd: 22 }] } },
          expiresAt: now + 6 * 3_600_000,
          callersCount: 2,
          fadersCount: 1,
          receiptId: "rcpt-sol",
        },
      ],
      settled: [
        { id: "s1", kind: "position", side: "call", source: "imessage", groupLabel: "DM", quote: "btc breaks 95k", outcome: "right", verdictLine: "closed in profit.", pnlUsd: 42.5, pnlDirection: "up", settledAt: now - 12 * day, receiptId: "r1" },
        { id: "s2", kind: "position", side: "call", source: "imessage", groupLabel: "DM", quote: "gold holds bid on cpi", outcome: "right", verdictLine: "closed in profit.", pnlUsd: 28.0, pnlDirection: "up", settledAt: now - 9 * day, receiptId: "r2" },
        { id: "s3", kind: "position", side: "fade", source: "telegram", groupLabel: "founders", quote: "eth flips sol this month", outcome: "wrong", verdictLine: "closed at loss.", pnlUsd: -18.5, pnlDirection: "down", settledAt: now - 7 * day, receiptId: "r3" },
        { id: "s4", kind: "position", side: "call", source: "imessage", groupLabel: "DM", quote: "jup volume hits ath", outcome: "right", verdictLine: "closed in profit.", pnlUsd: 64.0, pnlDirection: "up", settledAt: now - 5 * day, receiptId: "r4" },
        { id: "s5", kind: "position", side: "call", source: "imessage", groupLabel: "DM", quote: "oil spikes on inventory draw", outcome: "wrong", verdictLine: "closed at loss.", pnlUsd: -22.0, pnlDirection: "down", settledAt: now - 3 * day, receiptId: "r5" },
      ],
      rivalries: [],
    };
    return { status: 200, body };
  }

  if (method === "GET" && path === "/api/dashboard/agents") {
    const body: DashboardAgentsResponse = {
      agents: [
        {
          id: "ag-1",
          name: "NVDA earnings & momentum analyst",
          focus: "Watches NVDA price and AI capex news. Texts on ±8% moves.",
          kind: "analyst",
          symbols: ["NVDA"],
          status: "live",
          trigger: null,
          lastCheckedAt: now - 300_000,
          lastAlertAt: now - 2 * 3_600_000,
          lastAlertText: "NVDA up 12% since entry (+$112.10).",
          createdAt: now - 6 * day,
        },
        {
          id: "ag-2",
          name: "SOL pullback trigger",
          focus: "Ping if SOL drops below $175 support.",
          kind: "trigger",
          symbols: ["SOL"],
          status: "live",
          trigger: { kind: "price", symbol: "SOL", direction: "below", targetValue: 175, currentValue: 184.6 },
          lastCheckedAt: now - 180_000,
          lastAlertAt: null,
          lastAlertText: null,
          createdAt: now - 4 * day,
        },
        {
          id: "ag-3",
          name: "BTC macro & news analyst",
          focus: "Watches BTC price action and macro rate headlines.",
          kind: "analyst",
          symbols: ["BTC"],
          status: "live",
          trigger: null,
          lastCheckedAt: now - 240_000,
          lastAlertAt: now - 5 * 3_600_000,
          lastAlertText: "BTC holding $97.4k with positive spot bid.",
          createdAt: now - 3 * day,
        },
      ],
    };
    return { status: 200, body };
  }

  if (method === "GET" && path === "/api/markets/live") {
    const body: LiveMarketsResponse = {
      asOf: now,
      source: "live",
      perpCount: 8,
      eventCount: 4,
      spotCount: 4,
      featuredSpots: [
        { symbol: "SOL", name: "Solana", mint: "So11111111111111111111111111111111111111112", markUsd: 184.6 },
        { symbol: "JUP", name: "Jupiter", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", markUsd: 0.942 },
        { symbol: "WBTC", name: "Wrapped Bitcoin", mint: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", markUsd: 97420.0 },
        { symbol: "WETH", name: "Wrapped Ether", mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", markUsd: 3580.4 },
      ],
      featuredPerps: [
        { symbol: "NVDA", name: "Nvidia", assetClass: "equity", markUsd: 199.8, tickSize: 0.01, isolatedOnly: true, maxLeverage: 10 },
        { symbol: "SOL", name: "Solana", assetClass: "crypto", markUsd: 184.6, tickSize: 0.01, isolatedOnly: true, maxLeverage: 20 },
        { symbol: "BTC", name: "Bitcoin", assetClass: "crypto", markUsd: 97420.0, tickSize: 1, isolatedOnly: true, maxLeverage: 20 },
        { symbol: "TSLA", name: "Tesla", assetClass: "equity", markUsd: 253.98, tickSize: 0.01, isolatedOnly: true, maxLeverage: 10 },
        { symbol: "AAPL", name: "Apple", assetClass: "equity", markUsd: 244.15, tickSize: 0.01, isolatedOnly: true, maxLeverage: 10 },
        { symbol: "ETH", name: "Ethereum", assetClass: "crypto", markUsd: 3580.4, tickSize: 0.1, isolatedOnly: true, maxLeverage: 20 },
        { symbol: "XAU", name: "Gold", assetClass: "commodity", markUsd: 2684.5, tickSize: 0.1, isolatedOnly: true, maxLeverage: 20 },
        { symbol: "SPY", name: "S&P 500", assetClass: "equity", markUsd: 608.4, tickSize: 0.01, isolatedOnly: true, maxLeverage: 10 },
      ],
      featuredEvents: [
        { marketId: "FED-DEC", eventTitle: "Fed decision in December", title: "Fed cuts 25 bps in December", yesCents: 68, noCents: 32, volumeUsd: 1420000, closesAt: now + 11 * day },
        { marketId: "SOL-220", eventTitle: "Solana year-end price", title: "SOL above $220 by Dec 31", yesCents: 44, noCents: 56, volumeUsd: 680000, closesAt: now + 24 * day },
        { marketId: "BTC-110K", eventTitle: "Bitcoin price in December", title: "BTC above $110k by Dec 31", yesCents: 31, noCents: 69, volumeUsd: 2150000, closesAt: now + 24 * day },
        { marketId: "NVDA-220", eventTitle: "Nvidia Q4 close", title: "NVDA closes above $220", yesCents: 52, noCents: 48, volumeUsd: 540000, closesAt: now + 24 * day },
      ],
      policySummary: { allowedPrograms: [], transferRulesCount: 0, systemTransferAllowed: false, maxLeverage: 20 },
    };
    return { status: 200, body };
  }

  if (method === "GET" && path === "/api/markets/sparklines") {
    const mk = (base: number, drift: number, changePct: number) => {
      const prices = series(base, drift);
      return { prices, price: prices[prices.length - 1] ?? base, changePct };
    };
    const body: MarketSparklinesResponse = {
      sparklines: {
        NVDA: mk(178, 0.12, 12.4),
        SOL: mk(170, 0.09, 8.7),
        BTC: mk(93400, 0.04, 4.2),
        TSLA: mk(262, -0.03, -3.1),
        JUP: mk(0.84, 0.12, 11.8),
        ETH: mk(3490, 0.025, 2.6),
        AAPL: mk(240, 0.015, 1.4),
        XAU: mk(2634, 0.02, 1.9),
        SPY: mk(603, 0.01, 0.9),
        WBTC: mk(93400, 0.04, 4.2),
        WETH: mk(3490, 0.025, 2.6),
      },
    };
    return { status: 200, body };
  }

  if (method === "GET" && path.startsWith("/api/markets/chart")) {
    const params = new URLSearchParams(search);
    const sym = (params.get("symbol") || path.split("/").pop() || "NVDA").toUpperCase();
    const range = (params.get("range") || "1M") as ChartRange;
    const pts = series(sym === "NVDA" ? 178 : 150, 0.14, 48);
    const currentPrice = pts[pts.length - 1] ?? 199.8;
    const prevClose = pts[0] ?? 178;
    const body: MarketChartResponse = {
      symbol: sym,
      range,
      currentPrice,
      prevClose,
      changePct: 12.4,
      high: Math.max(...pts),
      low: Math.min(...pts),
      points: pts.map((price, idx) => ({ t: now - (48 - idx) * 6 * 3_600_000, price })),
    };
    return { status: 200, body };
  }

  if (method === "POST" && path === "/api/portfolio/build") {
    const body: PortfolioBuildResponse = {
      id: "pf-mock",
      name: "Rate-cut AI & crypto",
      thesis: "rate cuts send money back into ai and crypto this year, no memes",
      summary: "Compute leaders and the Solana rails they settle on.",
      holdings: [
        { symbol: "SOL", name: "Solana", venueKind: "spot", side: "long", targetBps: 3400, rationale: "Base Solana L1 asset held spot in wallet." },
        { symbol: "JUP", name: "Jupiter", venueKind: "spot", side: "long", targetBps: 3300, rationale: "Solana liquidity router." },
        { symbol: "NVDA", name: "Nvidia", venueKind: "perp", side: "long", targetBps: 3300, rationale: "Core AI accelerator compute exposure." },
      ],
      leftOut: [{ ticker: "BONK", reason: "excluded memecoins." }],
      coverage: "Checked 14 AI and Solana names against live spot and perp books.",
      minCallUsd: 15,
      previewUsd: 20,
      take: {
        id: "mock-take",
        source: "web",
        quote: "rate cuts send money back into ai and crypto this year, no memes",
        authorName: "sam",
        url: null,
        beliefs: [],
        legs: [
          { kind: "spot", label: "hold sol", symbol: "SOL", side: "long", reason: "Solana L1" },
          { kind: "spot", label: "hold jup", symbol: "JUP", side: "long", reason: "Solana liquidity" },
          { kind: "perp", label: "long nvda", symbol: "NVDA", side: "long", reason: "AI compute" },
        ],
        minCallUsd: 15,
        previewUsd: 20,
        payoff: { totalCostUsd: 20, maxLossUsd: 20, scenarios: [], curve: { kind: "moves", points: [{ movePct: -40, pnlUsd: -8 }, { movePct: 0, pnlUsd: 0 }, { movePct: 60, pnlUsd: 12 }] } },
        receiptId: "rcpt-mock",
        cardPngUrl: "/api/takes/mock/card.png",
        callersCount: 0,
        fadersCount: 0,
        createdAt: now,
      },
      engine: "deterministic",
    };
    return { status: 200, body };
  }

  return null;
}
