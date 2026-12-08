// The deterministic half: the shortlist, the verified build, and the executable basket it makes. Every built basket
// must pass the same sizing, payoff and requote a chat card's does.
import { describe, expect, it } from "vitest";
import {
  combineThesis, legsByPart, marksOf, maxThesisParts, minimumOf, offerKeys, payoff, requote, sizeBasket,
} from "../../src/basket/index.ts";
import type { Catalog } from "../../src/basket/index.ts";
import { MICRO_PER_USD } from "../../src/basket/config.ts";
import {
  basketShareBps, buildPortfolio, buildPortfolioFromBelief, buildShortlist, equalBps, formatPortfolioCard,
  isPortfolioPrompt, matchThemes, parseConstraints, portfolioMinimum, sizePortfolio,
} from "../../src/portfolio/index.ts";
import type { PortfolioPick, PortfolioProposal, SpotToken } from "../../src/portfolio/index.ts";
import { fedHold, liveCatalog, now } from "./catalog.ts";

const catalog = liveCatalog();
const offline = (text: string, from: Catalog = catalog, extra: { spot?: SpotToken[]; preferSpot?: boolean } = {}) =>
  buildPortfolioFromBelief({ text, catalog: from, openai: null, now, ...extra });
const sum = (proposal: PortfolioProposal) => proposal.holdings.reduce((total, { targetBps }) => total + targetBps, 0);
const symbols = (proposal: PortfolioProposal) => proposal.holdings.map(({ symbol, side }) => `${symbol} ${side}`);

/** The basket sizes at its least call and at $100, and its payoff reads every leg. */
function executes(proposal: PortfolioProposal) {
  const basket = proposal.basket!;
  expect(basket).not.toBeNull();
  expect(legsByPart(basket).length).toBe(basket.legs.length);
  const minimum = minimumOf(basket);
  for (const amount of [minimum, 100n * MICRO_PER_USD]) {
    const sized = sizeBasket(basket, amount);
    expect(sized.kind).toBe("sized");
    if (sized.kind !== "sized") return;
    expect(sized.spentMicros).toBeLessThanOrEqual(amount);
    const value = payoff(sized.basket, marksOf(catalog));
    expect(value.totalCostMicros).toBe(sized.spentMicros);
    expect(value.maxLossMicros).toBe(sized.spentMicros);
    expect(value.scenarios.map(({ kind }) => kind)).toEqual(["against", "flat", "thesis_hits"]);
  }
  expect(offerKeys(basket).length).toBeGreaterThanOrEqual(basket.legs.length);
  expect(requote(basket, catalog, now + 1_000)).toMatchObject({ kind: "basket" });
}

describe("equal weights", () => {
  it("sum to 10,000 bps with the leftover on the first holdings", () => {
    expect(equalBps(3)).toEqual([3334, 3333, 3333]);
    expect(equalBps(4)).toEqual([2500, 2500, 2500, 2500]);
    for (let count = 1; count <= 6; count++) expect(equalBps(count).reduce((a, b) => a + b, 0)).toBe(10_000);
  });
});

describe("the shortlist", () => {
  it("grounds a theme in the catalog: listed leaders first, unlisted ones marked", () => {
    const constraints = parseConstraints("build me an energy portfolio", catalog);
    const shortlist = buildShortlist({ theme: constraints.theme, named: [], excluded: new Set(), catalog });
    expect(shortlist.themes.map(({ id }) => id)[0]).toBe("energy");
    const status = Object.fromEntries(shortlist.candidates.map(({ symbol, status }) => [symbol, status]));
    expect(status).toMatchObject({ WTIOIL: "eligible", GOLD: "eligible", COPPER: "eligible", XOM: "unlisted", CVX: "unlisted" });
    expect(shortlist.holdable).toBeLessThan(shortlist.matched);
  });

  it("reads a power-demand thesis as power, not as the chips that draw it", () => {
    const theme = "Power demand from ai datacenter is going to explode";
    expect(matchThemes(theme)[0]!.id).toBe("power");
    const ranked = buildShortlist({ theme, named: [], excluded: new Set(), catalog }).candidates.map(({ symbol }) => symbol);
    expect(ranked).toContain("COPPER");
    expect(ranked.indexOf("COPPER")).toBeLessThan(ranked.includes("NVDA") ? ranked.indexOf("NVDA") : Infinity);
  });

  it("never lets a stray word add an asset outside the theme", () => {
    const shortlist = buildShortlist({ theme: "hawkish fed with gold, energy, and rate markets", named: ["GOLD"], excluded: new Set(), catalog });
    expect(shortlist.candidates.map(({ symbol }) => symbol)).not.toContain("TSLA");
  });

  it("keeps excluded matches apart, so the build can say them", () => {
    const shortlist = buildShortlist({ theme: "Solana ecosystem", named: ["SOL"], excluded: new Set(["kBONK", "WIF", "PUMP"]), catalog });
    expect(shortlist.candidates.map(({ symbol }) => symbol)).not.toEqual(expect.arrayContaining(["kBONK"]));
    expect(shortlist.excluded.map(({ symbol }) => symbol)).toEqual(expect.arrayContaining(["kBONK", "WIF", "PUMP"]));
  });
});

describe("the offline theme engine", () => {
  it("builds AI infrastructure into four equal perps with one line each", async () => {
    const proposal = await offline("AI infrastructure is going to dominate the next 12 months");
    expect(proposal).toMatchObject({ engine: "deterministic", name: "AI Infrastructure" });
    expect(symbols(proposal)).toEqual(["NVDA long", "AVGO long", "CRWV long", "TSM long"]);
    expect(proposal.holdings.every(({ venueKind, targetBps, rationale }) => venueKind === "perp" && targetBps === 2500 && rationale.length > 0)).toBe(true);
    expect(proposal.summary).toMatch(/AI/);
    expect(proposal.coverage).toMatch(/^Looked at \d+ assets that fit/);
    executes(proposal);
  });

  it("builds the Solana ecosystem with no memecoin, and says which were excluded and which aren't listed", async () => {
    const proposal = await offline("Solana ecosystem recovery, no memecoins");
    expect(symbols(proposal)).toEqual(["SOL long", "JUP long", "JTO long", "RAY long"]);
    const memes = ["kBONK", "WIF", "PUMP", "FARTCOIN", "DOGE", "kPEPE", "kSHIB"];
    expect(proposal.holdings.some(({ symbol }) => memes.includes(symbol))).toBe(false);
    expect(proposal.leftOut).toEqual(expect.arrayContaining([
      { ticker: "kBONK", name: "Bonk", reason: "excluded by your rule" },
      { ticker: "PYTH", name: "Pyth", reason: "not listed right now" },
    ]));
    executes(proposal);
  });

  it("hedges a hawkish Fed with short bonds, gold, oil, the dollar and a priced Fed market", async () => {
    const proposal = await offline("Hedge a hawkish Fed with gold, energy, and rate markets");
    expect(symbols(proposal)).toEqual(["GOLD long", "WTIOIL long", "TLT short", "USDJPY long", "fed-dec-hold yes"]);
    expect(proposal.holdings.map(({ targetBps }) => targetBps)).toEqual([2000, 2000, 2000, 2000, 2000]);
    const event = proposal.holdings.at(-1)!;
    expect(event).toMatchObject({ venueKind: "event", name: "Fed Decision in December? No change", leg: { kind: "event", outcome: "yes", marketId: fedHold.marketId } });
    expect(proposal.leftOut).toEqual(expect.arrayContaining([{ ticker: "XOM", name: "Exxon Mobil", reason: "not listed right now" }]));
    // Five legs on one basket; a chat thesis still holds at most three.
    expect(proposal.basket!.legs.length).toBe(5);
    expect(maxThesisParts).toBe(3);
    executes(proposal);
  });

  it("holds a 4-asset semis + AI ask to four, without TSLA", async () => {
    const proposal = await offline("Build me a 4-asset semiconductor + AI portfolio without TSLA");
    expect(proposal.name).toBe("Semiconductors + AI Infrastructure");
    expect(proposal.holdings.length).toBe(4);
    expect(proposal.holdings.map(({ symbol }) => symbol)).not.toContain("TSLA");
    expect(proposal.leftOut).toContainEqual({ ticker: "TSLA", name: "Tesla", reason: "excluded by your rule" });
    expect(proposal.shortfall).toBeUndefined();
    executes(proposal);
  });

  it("treats directional theme asks like \"short big tech\" as a short perp portfolio", async () => {
    expect(isPortfolioPrompt("short big tech", catalog)).toBe(true);
    const proposal = await offline("short big tech");
    expect(proposal.holdings.length).toBe(4);
    expect(proposal.holdings.every(({ venueKind, side }) => venueKind === "perp" && side === "short")).toBe(true);
    executes(proposal);
  });

  it("builds a named-only list from exactly those names", async () => {
    const proposal = await offline("NVDA, AMD and gold");
    expect(symbols(proposal)).toEqual(["NVDA long", "AMD long", "GOLD long"]);
    expect(proposal.holdings.map(({ targetBps }) => targetBps)).toEqual([3334, 3333, 3333]);
    executes(proposal);
  });

  it("cuts a six-holding ask to five and says so", async () => {
    const proposal = await offline("a 6-asset AI portfolio");
    expect(proposal.holdings.length).toBe(5);
    expect(proposal.shortfall).toBe("Asked for 6 holdings; a portfolio holds at most 5, so this has the top 5.");
    expect(sum(proposal)).toBe(10_000);
    executes(proposal);
  });

  it("says a paused market and an unlisted name, and builds from the rest", async () => {
    const paused = liveCatalog((recorded) => ({
      ...recorded, perps: recorded.perps.map((perp) => (perp.symbol === "NVDA" ? { ...perp, marketStatus: "paused" } : perp)),
    }));
    const proposal = await offline("AI infrastructure is going to dominate the next 12 months", paused);
    expect(proposal.holdings.map(({ symbol }) => symbol)).not.toContain("NVDA");
    expect(proposal.leftOut).toContainEqual({ ticker: "NVDA", name: "NVIDIA", reason: "market paused" });
    expect(proposal.holdings.length).toBe(4);
  });

  it("holds what's listed of a theme and names the leaders that aren't", async () => {
    const defense = await offline("build me a defense portfolio");
    expect(symbols(defense)).toEqual(["PLTR long", "SPCX long"]);
    expect(defense.leftOut).toContainEqual({ ticker: "LMT", name: "Lockheed Martin", reason: "not listed right now" });
    executes(defense);
  });

  it("has no basket when fewer than two holdings can be held, and says why", async () => {
    const one = await offline("build me a portfolio of nvidia and lockheed");
    expect(one).toMatchObject({
      holdings: [], basket: null,
      shortfall: "Only NVIDIA can be held right now, and a portfolio needs 2. You could take NVIDIA on its own.",
    });
    expect(one.leftOut).toContainEqual({ ticker: "LMT", name: "Lockheed Martin", reason: "not listed right now" });
    const nothing = await offline("build me a portfolio of lockheed, boeing and chevron");
    expect(nothing).toMatchObject({ holdings: [], basket: null, shortfall: "Nothing that fits is listed right now." });
  });
});

describe("buildPortfolio", () => {
  const constraints = parseConstraints("Build me a portfolio for AI without TSLA, no prediction markets", catalog);
  const build = (picks: PortfolioPick[], over: Partial<Parameters<typeof buildPortfolio>[0]> = {}) => buildPortfolio({
    thesis: "Build me a portfolio for AI without TSLA, no prediction markets", constraints, picks, name: "AI", summary: "AI wins.",
    engine: "model", catalog, now, ...over,
  });

  it("checks every pick: exclusions, venues, duplicates, aliases, made-up markets and unsafe lines", () => {
    const proposal = build([
      { kind: "asset", symbol: "TSLA", side: "long", rationale: "EVs." },
      { kind: "asset", symbol: "NVDA", side: "long", rationale: "Will double next year." },
      { kind: "asset", symbol: "nvda", side: "long", rationale: "Again." },
      { kind: "asset", symbol: "XAU", side: "long", rationale: "Gold as a hedge." },
      { kind: "asset", symbol: "XOM", side: "long", rationale: "Oil." },
      { kind: "asset", symbol: "FAKECOIN", side: "long", rationale: "Made up." },
      { kind: "event", marketId: "not-a-market", outcome: "yes", rationale: "Made up." },
      { kind: "event", marketId: fedHold.marketId, outcome: "yes", rationale: "Rates." },
    ]);
    expect(symbols(proposal)).toEqual(["NVDA long", "GOLD long"]);
    // The unsafe line falls back to the curated one.
    expect(proposal.holdings[0]!.rationale).toBe("Designs the GPUs most AI data centers train and run models on.");
    expect(proposal.holdings[1]!.rationale).toBe("Gold as a hedge.");
    expect(proposal.leftOut).toEqual([
      { ticker: "TSLA", name: "Tesla", reason: "excluded by your rule" },
      { ticker: "XOM", name: "Exxon Mobil", reason: "not listed right now" },
      { ticker: "FAKECOIN", name: "FAKECOIN", reason: "not listed right now" },
      { ticker: fedHold.marketId, name: "Fed Decision in December? No change", reason: "excluded by your rule" },
    ]);
    expect(sum(proposal)).toBe(10_000);
    executes(proposal);
  });

  it("says an event market too thin to price, and a closed one", () => {
    const open = parseConstraints("hedge a hawkish fed", catalog);
    const thin = { ...fedHold, marketId: "thin", eventId: "thin-event", yesAsks: [] };
    const closed = { ...fedHold, marketId: "closed", eventId: "closed-event", status: "closed" };
    const withMarkets = { ...catalog, events: [...catalog.events, thin, closed] };
    const proposal = build([
      { kind: "asset", symbol: "GOLD", side: "long", rationale: "Gold." },
      { kind: "asset", symbol: "TLT", side: "short", rationale: "Long bonds." },
      { kind: "event", marketId: "closed", outcome: "yes", rationale: "Hold." },
      { kind: "event", marketId: "thin", outcome: "yes", rationale: "Hold." },
    ], { constraints: open, catalog: withMarkets });
    expect(proposal.leftOut.map(({ ticker, reason }) => `${ticker}: ${reason}`)).toEqual(["closed: market closed", "thin: too thin to price right now"]);
    expect(proposal.basket!.legs.map((leg) => leg.kind)).toEqual(["perp", "perp"]);
  });

  it("holds a tradable spot token as spot when asked, outside the basket", () => {
    const spot: SpotToken[] = [{ symbol: "JITOSOL", name: "JitoSOL", mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", tradable: true }];
    const picks: PortfolioPick[] = ["SOL", "JUP", "JITOSOL"].map((symbol) => ({ kind: "asset", symbol, side: "long", rationale: "Solana." }));
    const solana = parseConstraints("solana ecosystem", catalog);
    const proposal = build(picks, { constraints: solana, spot, preferSpot: true });
    expect(proposal.holdings.map(({ symbol, venueKind }) => `${symbol} ${venueKind}`)).toEqual(["SOL perp", "JUP perp", "JITOSOL spot"]);
    expect(proposal.holdings[2]!.leg).toBeNull();
    expect(proposal.basket!.legs.length).toBe(2);
    expect(basketShareBps(proposal)).toBe(6667);
    const minimum = portfolioMinimum(proposal)!;
    expect(minimum).toBeGreaterThanOrEqual(minimumOf(proposal.basket!));
    const sized = sizePortfolio(proposal, minimum);
    expect(sized.basket).toMatchObject({ kind: "sized" });
    const at100 = sizePortfolio(proposal, 100n * MICRO_PER_USD);
    expect(at100.spot).toEqual([{ symbol: "JITOSOL", amountMicros: 33_330_000n }]);
    expect(at100.basketMicros).toBe(66_670_000n);
  });

  it("leaves the chat's thesis combining as it was", () => {
    const proposal = build([
      { kind: "asset", symbol: "NVDA", side: "long", rationale: "Chips." },
      { kind: "asset", symbol: "AMD", side: "long", rationale: "Chips." },
    ]);
    expect(combineThesis([proposal.basket!])).toBe(proposal.basket);
  });
});

describe("formatPortfolioCard", () => {
  it("says the name, each holding's share and line, what was left out, the preview and the least call", async () => {
    const proposal = await offline("Hedge a hawkish Fed with gold, energy, and rate markets");
    const card = formatPortfolioCard(proposal, 50n * MICRO_PER_USD, marksOf(catalog));
    const lines = card.split("\n");
    expect(lines[0]).toBe(`${proposal.name} · 5 holdings`);
    expect(lines[1]).toBe(proposal.summary);
    expect(card).toContain("20% short TLT perp · Tracks long-dated US Treasuries");
    expect(card).toContain("20% yes on Fed Decision in December? No change · Pays if the Fed holds rates");
    expect(card).toMatch(/left out: .*XOM \(not listed right now\)/);
    expect(card).toMatch(/at \$50: right [+-]?\$[\d.]+ · flat [+-]?\$[\d.]+ · max loss \$[\d.]+/);
    expect(card).toMatch(/min \$[\d.]+$/);
  });

  it("shows only the least call under it, and the reason when there's no portfolio", async () => {
    const proposal = await offline("AI infrastructure is going to dominate the next 12 months");
    const under = formatPortfolioCard(proposal, portfolioMinimum(proposal)! - 10_000n);
    expect(under).not.toMatch(/^at \$/m);
    expect(under).toMatch(/min \$[\d.]+$/);
    const none = await offline("build me a portfolio of lockheed, boeing and chevron");
    expect(formatPortfolioCard(none, 20n * MICRO_PER_USD)).toContain("Nothing that fits is listed right now.");
  });
});
