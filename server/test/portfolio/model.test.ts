// The model proposes from the grounded shortlist; code verifies. Any model failure falls back to the offline engine.
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildPortfolioFromBelief, portfolioModelConfig, renderPortfolioInput } from "../../src/portfolio/index.ts";
import type { BeliefClient } from "../../src/reader/reader.ts";
import { fedHold, liveCatalog, modelFailing, modelReturning, now } from "./catalog.ts";

const catalog = liveCatalog();
const quiet = { warn: vi.fn() };
afterEach(() => {
  quiet.warn.mockClear();
  vi.unstubAllEnvs();
});

const build = (text: string, openai: BeliefClient | null) => buildPortfolioFromBelief({ text, catalog, openai, now, logger: quiet });

describe("the model proposer", () => {
  it("asks for strict JSON grounded in the holdable shortlist, with Bluff's model and a timeout", async () => {
    const { client, calls } = modelReturning({ name: "", summary: "", picks: [], events: [] });
    await build("Build me a 3-asset AI portfolio without TSLA", client);
    const [{ body, options }] = calls as [(typeof calls)[number]];
    expect(body).toMatchObject({
      model: portfolioModelConfig.model, store: false, prompt_cache_key: "bluff-portfolio-builder",
      text: { format: { type: "json_schema", strict: true, name: "portfolio" } },
    });
    expect(portfolioModelConfig.model).toBe("gpt-6.1-terra");
    expect(options).toEqual({ timeout: portfolioModelConfig.timeoutMs });
    const input = JSON.parse(String(body.input));
    expect(input).toMatchObject({ count: 3, excluded: ["TSLA"], namedOnly: false, excludeEvents: false });
    const offered = input.candidates.map(({ symbol }: { symbol: string }) => symbol);
    expect(offered).toContain("NVDA");
    // Only what can be held is offered: never an excluded or unlisted asset.
    expect(offered).not.toContain("TSLA");
    expect(offered).not.toContain("XOM");
  });

  it("keeps the model's verified picks and lines, and drops anything off the shortlist", async () => {
    const { client } = modelReturning({
      name: "AI Compute Buildout",
      summary: "AI demand keeps pulling spend toward chips, memory and GPU clouds.",
      picks: [
        { symbol: "NVDA", side: "long", rationale: "Its GPUs are the default for training frontier models." },
        { symbol: "MU", side: "long", rationale: "Will double as HBM sells out." },
        { symbol: "TSLA", side: "long", rationale: "Robots." },
        { symbol: "ZZZ", side: "long", rationale: "Made up." },
        { symbol: "CRWV", side: "long", rationale: "Rents GPU clusters to AI labs." },
      ],
      events: [{ marketId: "made-up", outcome: "yes", rationale: "Made up." }],
    });
    const proposal = await build("Build me a 3-asset AI portfolio without TSLA", client);
    expect(proposal).toMatchObject({ engine: "model", name: "AI Compute Buildout", summary: "AI demand keeps pulling spend toward chips, memory and GPU clouds." });
    expect(proposal.holdings.map(({ symbol, rationale }) => [symbol, rationale])).toEqual([
      ["NVDA", "Its GPUs are the default for training frontier models."],
      // The unsafe line falls back to the curated one.
      ["MU", "Makes the DRAM and high-bandwidth memory that AI accelerators need."],
      ["CRWV", "Rents GPU clusters to AI labs."],
    ]);
    expect(proposal.holdings.map(({ targetBps }) => targetBps)).toEqual([3334, 3333, 3333]);
    expect(proposal.basket!.legs.length).toBe(3);
    expect(quiet.warn).not.toHaveBeenCalled();
  });

  it("takes a hedge only from the event markets it was given, and cleans its name and summary", async () => {
    const { client, calls } = modelReturning({
      name: "A Very Long Portfolio Name That Will Not Fit On A Card",
      summary: "Rates stay 50 bps higher than priced.",
      picks: [
        { symbol: "TLT", side: "short", rationale: "Long Treasuries lose value as long rates rise." },
        { symbol: "GOLD", side: "long", rationale: "A store of value outside the dollar system." },
      ],
      events: [{ marketId: fedHold.marketId, outcome: "yes", rationale: "Pays if the Fed holds in December." }],
    });
    const proposal = await build("Hedge a hawkish Fed with gold, energy, and rate markets", client);
    const offered = JSON.parse(String(calls[0]!.body.input)).events.map(({ marketId }: { marketId: string }) => marketId);
    expect(offered).toContain(fedHold.marketId);
    expect(proposal.holdings.map(({ symbol, side, venueKind }) => `${symbol} ${side} ${venueKind}`))
      .toEqual(["TLT short perp", "GOLD long perp", "fed-dec-hold yes event"]);
    expect(proposal.name).toBe("Hawkish Fed Hedge + Energy & Commodities");
    expect(proposal.summary).toBe("Rates stay high: long bonds fall while gold, oil and the dollar hold up.");
  });

  it("renders only holdable candidates and the given events into its input", () => {
    const text = renderPortfolioInput({
      thesis: "x", now, events: [fedHold],
      constraints: { theme: "x", exclusions: [], excludedSymbols: [], unresolvedExclusions: [], excludeEvents: false, named: [], namedOnly: false },
      candidates: [{ symbol: "NVDA", name: "NVIDIA", assetClass: "equity", catalogSymbol: "NVDA", status: "eligible", side: "long", blurb: "GPUs.", tags: [], named: false, score: 1 }],
    });
    expect(JSON.parse(text)).toEqual({
      today: "2026-12-01", belief: "x", count: null, namedOnly: false, named: [], excluded: [], excludeEvents: false,
      candidates: [{ symbol: "NVDA", name: "NVIDIA", assetClass: "equity", venue: "perp", about: "GPUs.", side: "long" }],
      events: [{ marketId: fedHold.marketId, question: "Fed Decision in December? No change", closes: expect.any(String) }],
    });
  });
});

describe("the offline fallback", () => {
  it("builds the same portfolio offline when the model call fails", async () => {
    const offline = await build("AI infrastructure is going to dominate the next 12 months", null);
    const failed = await build("AI infrastructure is going to dominate the next 12 months", modelFailing());
    expect(failed.engine).toBe("deterministic");
    expect(failed.holdings).toEqual(offline.holdings);
    expect(quiet.warn).toHaveBeenCalledWith(expect.stringContaining("Request timed out."));
  });

  it("falls back when the model's answer holds nothing, isn't JSON, or isn't complete", async () => {
    const empty = modelReturning({ name: "Nothing", summary: "", picks: [{ symbol: "ZZZ", side: "long", rationale: "x" }], events: [] }).client;
    const garbled = { responses: { create: async () => ({ status: "completed", output: [], output_text: "{not json", usage: null }) } } as unknown as BeliefClient;
    const cut = { responses: { create: async () => ({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [], output_text: "", usage: null }) } } as unknown as BeliefClient;
    for (const client of [empty, garbled, cut]) {
      const proposal = await build("Solana ecosystem recovery, no memecoins", client);
      expect(proposal.engine).toBe("deterministic");
      expect(proposal.holdings.map(({ symbol }) => symbol)).toEqual(["SOL", "JUP", "JTO", "RAY"]);
    }
    expect(quiet.warn).toHaveBeenCalledTimes(3);
  });

  it("never calls a model without OPENAI_API_KEY", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const proposal = await buildPortfolioFromBelief({ text: "Crypto majors for the next cycle", catalog, now, logger: quiet });
    expect(proposal).toMatchObject({ engine: "deterministic", name: "Crypto Majors" });
    expect(proposal.holdings.map(({ symbol }) => symbol)).toEqual(["BTC", "ETH", "SOL", "XRP"]);
  });
});
