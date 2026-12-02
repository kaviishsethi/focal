import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { ResponseUsage } from "openai/resources/responses/responses";
import { z } from "zod";
import { renderDate } from "../basket/render.ts";
import type { EventBelief, EventMarket, MarketRelation } from "../basket/types.ts";
import { readerConfig } from "./config.ts";
import { newYorkDate } from "./prompt.ts";
import type { BeliefClient, ReaderDeps } from "./reader.ts";

const relations = ["yes_if_true", "no_if_true", "partial", "unrelated"] as const;
export const marketOutput = z.object({
  relations: z.array(z.object({ marketId: z.string(), relation: z.enum(relations) })),
});

export interface MarketReading {
  relations: MarketRelation[];
  dropped: number;
  usage: ResponseUsage | null;
}

// The stance is left out on purpose: the model reads only what YES pays on, and code picks the side.
export const marketInstructions = `You read prediction markets for Bluff. A member made a claim about an event. For each candidate market, say how the market's YES outcome relates to the claim coming true.

Relations:
- "yes_if_true": YES pays exactly when the claim comes true, and only then.
- "no_if_true": NO pays exactly when the claim comes true, and only then: the market asks the claim's exact opposite.
- "partial": the market is about the same thing but resolves differently somewhere: a different size or amount ("cuts 50 bps" against "cuts"), a different threshold or range, a different date, month, meeting or period, a narrower or wider outcome, or a different person, team, company or measure.
- "unrelated": anything else.

A market's question is its event title plus its market title: "Fed Decision in December?" with market "25 bps decrease" asks whether the Fed cuts by exactly 25 bps in December. A market only matches when everything in the claim, including its time words read against today's date, and everything in the market's question agree. The close date is when trading stops, which is usually around when the market resolves. When in doubt, use "partial" or "unrelated": a wrong match puts a member's money behind something they didn't say.

The input is JSON: today (New York date), claim, horizon (the member's time frame: today, week, weeks, months or unspecified), and markets, each with marketId, event (event title), market (market title) and closes (New York date). Return one relation for every market, using its marketId exactly.`;

let defaultClient: OpenAI | undefined;

export function renderMarketInput(belief: EventBelief, candidates: readonly EventMarket[], now: number): string {
  return JSON.stringify({
    today: newYorkDate(now),
    claim: belief.claim,
    horizon: belief.horizon,
    markets: candidates.map((market) => ({
      marketId: market.marketId, event: market.eventTitle, market: market.title, closes: renderDate(market.closesAt),
    })),
  });
}

// One call per event belief. Throws when the read failed; relations for markets that weren't candidates are dropped.
export async function readMarkets(
  belief: EventBelief, candidates: readonly EventMarket[], now: number, deps: ReaderDeps = {},
): Promise<MarketReading> {
  if (candidates.length === 0) return { relations: [], dropped: 0, usage: null };
  const client: BeliefClient = deps.client ?? (defaultClient ??= new OpenAI());
  const response = await client.responses.create({
    model: deps.model ?? readerConfig.model,
    instructions: marketInstructions,
    input: renderMarketInput(belief, candidates, now),
    reasoning: { effort: readerConfig.reasoningEffort },
    text: { format: zodTextFormat(marketOutput, "relations") },
    max_output_tokens: readerConfig.maxOutputTokens,
    prompt_cache_key: readerConfig.marketPromptCacheKey,
    store: false,
  }, { timeout: readerConfig.timeoutMs });

  if (response.status !== "completed") {
    throw new Error(`Market read ${response.status}: ${response.incomplete_details?.reason ?? "no reason given"}`);
  }
  if (response.output.some((item) => item.type === "message" && item.content.some((part) => part.type === "refusal"))) {
    throw new Error("Market read refused");
  }
  let output: unknown;
  try {
    output = JSON.parse(response.output_text);
  } catch {
    throw new Error("Market read returned invalid JSON");
  }
  const parsed = marketOutput.safeParse(output);
  if (!parsed.success) throw new Error("Market read returned the wrong shape");
  const ids = new Set(candidates.map((market) => market.marketId));
  const kept = parsed.data.relations.filter((relation) => ids.has(relation.marketId));
  return { relations: kept, dropped: parsed.data.relations.length - kept.length, usage: response.usage ?? null };
}
