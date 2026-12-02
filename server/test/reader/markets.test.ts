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
  it("sends the claim, horizon and venue words but never the stance or quote, under a strict schema", async () => {
    const [first, second] = candidates;
    if (!first || !second) throw new Error("Missing unemployment fixtures");
    const { client, create } = clientReturning(JSON.stringify({ relations: [
      { marketId: first.marketId, relation: "yes_if_true" }, { marketId: "invented", relation: "yes_if_true" },
      { marketId: second.marketId, relation: "partial" },
    ] }));
    const reading = await readMarkets(belief, candidates, now, { client });
    expect(reading.relations).toEqual([
      { marketId: first.marketId, relation: "yes_if_true" }, { marketId: second.marketId, relation: "partial" },
    ]);
    expect(reading.dropped).toBe(1);
    const [body, options] = create.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, unknown>];
    expect(body).toMatchObject({
      model: readerConfig.model, reasoning: { effort: "low" }, store: false,
      prompt_cache_key: readerConfig.marketPromptCacheKey, text: { format: { type: "json_schema", strict: true } },
    });
    expect(options).toEqual({ timeout: readerConfig.timeoutMs });
    expect(JSON.parse(String(body.input))).toEqual({
      today: "2026-12-01",
      claim: belief.claim,
      horizon: "week",
      markets: candidates.map((market) => ({
        marketId: market.marketId, event: "November Unemployment Rate", market: market.title, closes: "dec 4",
      })),
    });
    expect(renderMarketInput(belief, candidates, now)).not.toMatch(/no way|"stance"/);
  });

  it("makes no call without candidates and throws on a failed read", async () => {
    const { client, create } = clientReturning("{}");
    expect(await readMarkets(belief, [], now, { client })).toEqual({ relations: [], dropped: 0, usage: null });
    expect(create).not.toHaveBeenCalled();
    await expect(readMarkets(belief, candidates, now, clientReturning("{\"relations\": [")))
      .rejects.toThrow("invalid JSON");
    await expect(readMarkets(belief, candidates, now, clientReturning("{\"relations\": [{\"marketId\": 1}]}")))
      .rejects.toThrow("wrong shape");
    await expect(readMarkets(belief, candidates, now, clientReturning("{}", { status: "incomplete" })))
      .rejects.toThrow("incomplete");
  });
});
