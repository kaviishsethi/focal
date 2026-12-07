import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { ResponseUsage } from "openai/resources/responses/responses";
import { z } from "zod";
import { isCompleteReading } from "../basket/claims.ts";
import { renderDate } from "../basket/render.ts";
import type { EventBelief, EventMarket, MarketRelation } from "../basket/types.ts";
import { openAiServiceTier, readerConfig } from "./config.ts";
import { newYorkDate } from "./prompt.ts";
import type { BeliefClient, ReaderDeps } from "./reader.ts";

const relations = ["yes_if_true", "no_if_true", "partial", "unrelated"] as const;
export const marketOutput = z.object({
  relations: z.array(z.object({ marketId: z.string(), relation: z.enum(relations) })),
});

export interface MarketReading {
  relations: MarketRelation[];
  usage: ResponseUsage | null;
}

// The stance is left out on purpose: the model reads only what YES pays on, and code picks the side.
export const marketInstructions = `You read prediction markets for focal. A member made a claim about an event; the claim is a neutral statement of the event, and the quote is the member's own words. For each candidate market, say how the market's YES outcome relates to the claim coming true.

Relations:
- "yes_if_true": YES pays exactly when the claim comes true, and only then.
- "no_if_true": NO pays exactly when the claim comes true, and only then: the market asks the claim's exact opposite.
- "partial": the market is about the same thing but resolves differently in substance: a different size or amount ("cuts 50 bps" against "cuts"), a different threshold or range, a different date, month, meeting or period, a narrower or wider outcome, or a different person, team, company or measure.
- "unrelated": anything else.

A market's question is its event title plus its market title: "Fed Decision in December?" with market "25 bps decrease" asks whether the Fed cuts by exactly 25 bps in December. When a market has rules, the rules decide exactly what YES pays on, whatever the titles suggest. A market only matches when everything in the claim, including its time words read against today's date, and everything in the market's question and rules agree. The close date is when trading stops, which is often a few days after the event's own cutoff so the result can be reported or published: when the rules measure the exact date or period the claim states, a slightly later close date is still an exact match, not "partial". Standard settlement wording in the rules, such as winning "and accepting" a nomination, a result being "officially confirmed", or naming the official source that reports it, does not make a plain claim ("wins the nomination") "partial" when the event, the person or entity, any threshold and the period all agree. Keep "partial" for the differences in substance listed above.

Use the quote only for details the claim may have dropped, such as an amount, a date, a condition or the exact measure. Judge every relation against the claim coming true, whatever the member themselves expects: a member who says it won't happen still made the same claim. When in doubt, use "partial" or "unrelated": a wrong match puts a member's money behind something they didn't say.

The input is JSON: today (New York date), claim, quote, horizon (the member's time frame: today, week, weeks, months or unspecified), and markets, each with marketId, event (event title), market (market title), rules (the venue's settlement rules, or null when it gave none) and closes (New York date). Return exactly one relation for every market, using its marketId exactly, and nothing else.`;

let defaultClient: OpenAI | undefined;

export function renderMarketInput(belief: EventBelief, candidates: readonly EventMarket[], now: number): string {
  return JSON.stringify({
    today: newYorkDate(now),
    claim: belief.claim,
    quote: belief.quote,
    horizon: belief.horizon,
    markets: candidates.map((market) => ({
      marketId: market.marketId, event: market.eventTitle, market: market.title, rules: market.rules,
      closes: renderDate(market.closesAt),
    })),
  });
}

// One call per event belief. Throws when the read failed, including a reading that misses, repeats or adds a market.
export async function readMarkets(
  belief: EventBelief, candidates: readonly EventMarket[], now: number, deps: ReaderDeps = {},
): Promise<MarketReading> {
  if (candidates.length === 0) return { relations: [], usage: null };
  const client: BeliefClient = deps.client ?? (defaultClient ??= new OpenAI());
  const serviceTier = openAiServiceTier();
  const response = await client.responses.create({
    model: deps.model ?? readerConfig.model,
    instructions: marketInstructions,
    input: renderMarketInput(belief, candidates, now),
    reasoning: { effort: readerConfig.reasoningEffort },
    text: { format: zodTextFormat(marketOutput, "relations") },
    max_output_tokens: readerConfig.maxOutputTokens,
    prompt_cache_key: readerConfig.marketPromptCacheKey,
    ...(serviceTier ? { service_tier: serviceTier } : {}),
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
  if (!isCompleteReading(candidates, parsed.data.relations)) throw new Error("Market read was incomplete");
  return { relations: parsed.data.relations, usage: response.usage ?? null };
}
