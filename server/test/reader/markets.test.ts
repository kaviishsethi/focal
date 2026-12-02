import { describe, expect, it, vi } from "vitest";
import type { EventBelief } from "../../src/basket/index.ts";
import { readerConfig } from "../../src/reader/config.ts";
import { readMarkets, renderMarketInput } from "../../src/reader/markets.ts";
import type { BeliefClient } from "../../src/reader/reader.ts";
import { loadCatalog, now } from "../fixtures/load.ts";

const candidates = loadCatalog("recorded").events.filter(({ eventId }) => eventId === "POLY-1357780").slice(0, 2);
const belief: EventBelief = {
  kind: "event", id: "b", groupId: "g", memberId: "m", messageIds: ["1"], quote: "no way unemployment hits 4.2%",
  claim: "The November unemployment rate comes in at 4.2%", stance: "no", topics: ["unemployment"],
  horizon: "week", confidence: "high", tell: null, at: now,
};

function clientReturning(outputText: string, extra: Record<string, unknown> = {}) {
  const create = vi.fn(async () => ({
    status: "completed", output: [], output_text: outputText, usage: { input_tokens: 10, output_tokens: 5 }, ...extra,
  }));
  return { client: { responses: { create } } as unknown as BeliefClient, create };
}

describe("market reader", () => {
  it("sends the claim, quote, horizon, venue words and rules but never the stance, under a strict schema", async () => {
    const [first, second] = candidates;
    if (!first || !second) throw new Error("Missing unemployment fixtures");
    const ruled = [first, { ...second, rules: "Resolves YES if the BLS reports 4.2% for November." }];
    const relations = [
      { marketId: first.marketId, relation: "yes_if_true" }, { marketId: second.marketId, relation: "partial" },
    ];
    const { client, create } = clientReturning(JSON.stringify({ relations }));
    const reading = await readMarkets(belief, ruled, now, { client });
    expect(reading.relations).toEqual(relations);
    const [body, options] = create.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, unknown>];
    expect(body).toMatchObject({
      model: readerConfig.model, reasoning: { effort: "low" }, store: false,
      prompt_cache_key: readerConfig.marketPromptCacheKey, text: { format: { type: "json_schema", strict: true } },
    });
    expect(options).toEqual({ timeout: readerConfig.timeoutMs });
    expect(JSON.parse(String(body.input))).toEqual({
      today: "2026-12-01",
      claim: belief.claim,
      quote: belief.quote,
      horizon: "week",
      markets: ruled.map((market) => ({
        marketId: market.marketId, event: "November Unemployment Rate", market: market.title, rules: market.rules,
        closes: "dec 4",
      })),
    });
    expect(first.rules).toBeNull();
    expect(renderMarketInput(belief, candidates, now)).not.toMatch(/"stance"/);
  });

  it("fails a reading that misses, repeats or adds a market", async () => {
    const [first, second] = candidates;
    if (!first || !second) throw new Error("Missing unemployment fixtures");
    const yes = (marketId: string) => ({ marketId, relation: "yes_if_true" });
    for (const relations of [
      [yes(first.marketId)],
      [yes(first.marketId), yes(second.marketId), yes(second.marketId)],
      [yes(first.marketId), yes(second.marketId), yes("invented")],
      [yes(first.marketId), yes("invented")],
    ]) {
      await expect(readMarkets(belief, candidates, now, clientReturning(JSON.stringify({ relations }))))
        .rejects.toThrow("incomplete");
    }
  });

  it("makes no call without candidates and throws on a failed read", async () => {
    const { client, create } = clientReturning("{}");
    expect(await readMarkets(belief, [], now, { client })).toEqual({ relations: [], usage: null });
    expect(create).not.toHaveBeenCalled();
    await expect(readMarkets(belief, candidates, now, clientReturning("{\"relations\": [")))
      .rejects.toThrow("invalid JSON");
    await expect(readMarkets(belief, candidates, now, clientReturning("{\"relations\": [{\"marketId\": 1}]}")))
      .rejects.toThrow("wrong shape");
    await expect(readMarkets(belief, candidates, now, clientReturning("{}", { status: "incomplete" })))
      .rejects.toThrow("incomplete");
  });
});
