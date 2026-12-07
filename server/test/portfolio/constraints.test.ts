// What a portfolio ask says beyond its theme, read in code: the count, the exclusions, named-only lists, whether it's
// a portfolio ask at all, and the rule every model-written line must pass.
import { describe, expect, it } from "vitest";
import {
  basketNameOf, cleanRationale, cleanSummary, isPortfolioPrompt, onlyNames, parseConstraints, parseExclusions,
  portfolioName, requestedCount, requestedCountRaw, themeOf, themes, withoutExclusions,
} from "../../src/portfolio/index.ts";
import { liveCatalog } from "./catalog.ts";

const catalog = liveCatalog();

describe("requestedCount", () => {
  it("reads a count of holdings however it's worded", () => {
    expect(requestedCount("Build me a 4-asset semiconductor + AI portfolio without TSLA")).toBe(4);
    expect(requestedCount("give me five coins for the solana ecosystem")).toBe(5);
    expect(requestedCount("top 3 AI plays")).toBe(3);
    expect(requestedCount("3 AI or chip stocks")).toBe(3);
  });

  it("keeps the count to 2..6, and keeps what was asked", () => {
    expect(requestedCountRaw("a 10-stock AI portfolio")).toBe(10);
    expect(requestedCount("a 10-stock AI portfolio")).toBe(6);
    expect(requestedCount("a 1-asset portfolio")).toBe(2);
  });

  it("never reads a time, a percent or an amount as a count", () => {
    expect(requestedCount("AI infrastructure is going to dominate the next 12 months")).toBeUndefined();
    expect(requestedCount("put 50 dollars into energy")).toBeUndefined();
    expect(requestedCount("crypto up 10 percent this year")).toBeUndefined();
  });
});

describe("exclusions", () => {
  it("reads every way of leaving something out", () => {
    expect(parseExclusions("Build me a 4-asset semiconductor + AI portfolio without TSLA")).toEqual(["TSLA"]);
    expect(parseExclusions("Solana ecosystem recovery, no memecoins")).toEqual(["memecoins"]);
    expect(parseExclusions("AI stocks ex-NVDA")).toEqual(["NVDA"]);
    expect(parseExclusions("big tech excluding Apple and Meta")).toEqual(["Apple", "Meta"]);
    expect(parseExclusions("hedge rates, no prediction markets")).toEqual(["prediction"]);
  });

  it("ignores cues that name nothing", () => {
    expect(parseExclusions("no way ai stops here, build me a portfolio")).toEqual([]);
    expect(parseExclusions("no more than 5 holdings in defense")).toEqual([]);
  });

  it("takes the clauses out of the theme", () => {
    expect(withoutExclusions("semis without NVDA")).toBe("semis");
    expect(themeOf("Build me a 4-asset semiconductor + AI portfolio without TSLA")).toBe("semiconductor + AI");
    expect(themeOf("Solana ecosystem recovery, no memecoins")).toBe("Solana ecosystem recovery");
  });

  it("resolves tickers, groups and themes to symbols, and never a memecoin back in", () => {
    const solana = parseConstraints("Solana ecosystem recovery, no memecoins", catalog);
    expect(solana.excludedSymbols).toEqual(expect.arrayContaining(["kBONK", "WIF", "FARTCOIN", "DOGE", "PUMP"]));
    expect(solana.excludedSymbols).not.toContain("SOL");
    expect(solana.named).toEqual(["SOL"]);

    const semis = parseConstraints("Build me a 4-asset semiconductor + AI portfolio without TSLA", catalog);
    expect(semis).toMatchObject({ count: 4, excludedSymbols: ["TSLA"], named: [], namedOnly: false, excludeEvents: false });

    expect(parseConstraints("macro hedge, no crypto", catalog).excludedSymbols).toEqual(expect.arrayContaining(["BTC", "SOL", "COIN", "MSTR"]));
    expect(parseConstraints("hawkish fed hedge, no prediction markets", catalog).excludeEvents).toBe(true);
    expect(parseConstraints("ai portfolio without flurbos", catalog).unresolvedExclusions).toEqual(["flurbos"]);
  });
});

describe("named-only", () => {
  it("is a list of names and nothing else", () => {
    expect(onlyNames("NVDA, AMD and TSM", ["NVDA", "AMD", "TSM"])).toBe(true);
    expect(onlyNames("build me a portfolio of nvidia and broadcom", ["nvidia", "broadcom"])).toBe(true);
    expect(onlyNames("AI stocks like nvidia", ["nvidia"])).toBe(false);
    expect(onlyNames("nvidia and the AI buildout", ["nvidia"])).toBe(false);
  });

  it("reads the names as canonical symbols, in the order said", () => {
    const named = parseConstraints("gold, solana and $NVDA", catalog);
    expect(named).toMatchObject({ named: ["GOLD", "SOL", "NVDA"], namedOnly: true });
    // Everyday-word tickers are named only in capitals.
    expect(parseConstraints("arm yourself for the AI boom", catalog).named).toEqual([]);
    expect(parseConstraints("ARM and AMD", catalog).named).toEqual(["ARM", "AMD"]);
  });
});

describe("isPortfolioPrompt", () => {
  it("is true for portfolio asks and broad beliefs", () => {
    for (const text of [
      "AI infrastructure is going to dominate the next 12 months",
      "Solana ecosystem recovery, no memecoins",
      "Hedge a hawkish Fed with gold, energy, and rate markets",
      "Build me a 4-asset semiconductor + AI portfolio without TSLA",
      "NVDA, AMD and TSM",
      "I want exposure to defense",
      "i think we see rotation into crypto",
      "capital flows into semis this quarter",
      "tech stocks recovery this quarter",
    ]) expect(isPortfolioPrompt(text, catalog), text).toBe(true);
  });

  it("is false for one asset's price call, one event, or no take", () => {
    for (const text of [
      "btc hits 100k this month, easy",
      "nvda rips and fed cuts",
      "fed cuts rates in december, lock it",
      "sol mooning to 300",
      "lol jensen's cooking again, i'm not selling nvda",
      "openai ipo before 2027? no way",
      "pizza is the best food",
    ]) expect(isPortfolioPrompt(text, catalog), text).toBe(false);
  });
});

describe("what a model may say", () => {
  it("keeps a plain line about the business", () => {
    expect(cleanRationale("Designs the GPUs most AI data centers train on.")).toBe("Designs the GPUs most AI data centers train on.");
  });

  it("rejects figures, returns, targets, forecasts and advice", () => {
    for (const line of [
      "Up 40% this year on AI demand.",
      "Could hit $200 by summer.",
      "A $5 trillion company.",
      "Guaranteed winner of the AI race.",
      "You should buy this before earnings.",
      "Undervalued against its peers.",
      "Strong returns as data centers grow.",
      "Will double as rates fall.",
      "A 10x opportunity.",
      "Analysts set a price target well above here.",
      "Rates stay 50 bps higher than priced.",
    ]) expect(cleanRationale(line), line).toBe("");
  });

  it("cuts a long line at a word, and a summary to its first sentence", () => {
    const long = `${"Builds the networking silicon that links data-center clusters together ".repeat(3)}end.`;
    const cut = cleanRationale(long);
    expect(cut.length).toBeLessThanOrEqual(140);
    expect(cut.endsWith("…")).toBe(true);
    expect(cleanSummary("AI spend flows to chips. Then it flows to power.")).toBe("AI spend flows to chips.");
    expect(cleanSummary("AI names rip 50% next year.")).toBe("");
  });

  it("names a portfolio in at most 44 characters", () => {
    const ai = themes.find(({ id }) => id === "ai")!;
    expect(portfolioName("AI Infrastructure Leaders", "x", [ai])).toBe("AI Infrastructure Leaders");
    expect(portfolioName("A name that is far too long to ever fit on one card line", "x", [ai])).toBe("AI Infrastructure");
    expect(portfolioName("Guaranteed 10x Winners", "x", [ai])).toBe("AI Infrastructure");
    expect(basketNameOf("Build me a portfolio for the great onchain treasury migration of the coming decade").length).toBeLessThanOrEqual(44);
    for (const theme of themes) expect(theme.label.length).toBeLessThanOrEqual(44);
  });

  it("holds every curated summary to the same rule", () => {
    for (const theme of themes) expect(cleanSummary(theme.summary), theme.id).toBe(theme.summary);
  });
});
