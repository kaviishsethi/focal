// The portfolio build's one door to a model, in the reader's style (reader/reader.ts): OpenAI's Responses API with a
// strict JSON schema. The model reads the belief and proposes holdings from the grounded shortlist only (and at most
// one event market from the candidates given), with a title, a one-sentence summary and a line per pick. It never
// sets a weight, never sees money, and never enforces a rule: builder.ts checks every pick and decides the rest.
import { zodTextFormat } from "openai/helpers/zod";
import type { ResponseUsage } from "openai/resources/responses/responses";
import { z } from "zod";
import { renderDate } from "../basket/render.ts";
import type { EventMarket } from "../basket/types.ts";
import { openAiServiceTier, readerConfig } from "../reader/config.ts";
import { newYorkDate } from "../reader/prompt.ts";
import type { BeliefClient } from "../reader/reader.ts";
import { questionOf } from "./builder.ts";
import { canonicalSymbol } from "./themes.ts";
import type { Candidate } from "./themes.ts";
import type { PortfolioConstraints, PortfolioPick } from "./types.ts";

export const portfolioModelConfig = {
  model: readerConfig.model,
  reasoningEffort: "low",
  maxOutputTokens: 3_000,
  timeoutMs: 25_000,
  promptCacheKey: "focal-portfolio-builder",
  /** The most picks read back from one answer. */
  maxPicks: 8,
} as const;

export const portfolioOutput = z.object({
  name: z.string(),
  summary: z.string(),
  picks: z.array(z.object({ symbol: z.string(), side: z.enum(["long", "short"]), rationale: z.string() })),
  events: z.array(z.object({ marketId: z.string(), outcome: z.enum(["yes", "no"]), rationale: z.string() })),
});

export const portfolioInstructions = `You build researched portfolios for focal, an investing agent. A member states an investing belief or theme, or names assets; you choose the holdings that most directly express it.

The input is JSON: today (New York date), belief (the member's words), count (holdings asked for, or null), namedOnly (true when the member only listed assets), named (symbols the member named), excluded (what the member asked to leave out, as they wrote it), excludeEvents, candidates (the only assets you may choose: symbol, name, assetClass, venue, about, side, the way the theme holds it) and events (open prediction markets you may choose one hedge from: marketId, question, closes).

Rules:
- picks: choose only from candidates, using each symbol exactly as given. Never invent a symbol, and never pick anything the member asked to leave out.
- Only pick assets that genuinely express the member's thesis. If none of the listed candidates fit (e.g. US banks when no bank stocks are listed, or a single company that is not in candidates), return empty picks and events rather than padding with unrelated stocks or crypto.
- When count is set, pick up to that many matching candidates; otherwise pick 3 to 5 (or fewer if only 1 to 2 genuinely fit). When namedOnly is true, pick exactly the named symbols in their order and nothing else.
- Put named symbols first, then the most direct fits. Prefer distinct exposures over near-duplicates (never pick two tickers for the same company).
- side: "long" when the belief is right as the asset rises, "short" when it is right as the asset falls (a hawkish rates view holds long-dated Treasuries short; a stronger yen is short USDJPY). Most picks are long. The candidate's side is a good default.
- events: at most one, only when a market directly expresses or hedges the belief, with the outcome that pays when the belief is right. Empty when none fits or excludeEvents is true.
- rationale: one plain sentence of at most 120 characters on what the asset or market is and how it ties to the belief. Facts about the business, network or market only: no numbers, percentages, prices, returns, targets, forecasts, URLs or advice.
- name: a 2 to 5 word title-case name for the portfolio, at most 44 characters, never the request itself (e.g. "AI Infrastructure").
- summary: one plain sentence, at most 160 characters, stating the thesis the holdings express, with no numbers, forecasts, URLs or advice.
If the words are not an investing belief or a request for holdings, answer with empty picks and events.`;

export interface PortfolioModelInput {
  thesis: string;
  constraints: PortfolioConstraints;
  /** The shortlist's holdable candidates, best first. */
  candidates: readonly Candidate[];
  events: readonly EventMarket[];
  now: number;
}

export interface ModelProposal {
  name: string;
  summary: string;
  picks: PortfolioPick[];
  usage: ResponseUsage | null;
}

export function renderPortfolioInput({ thesis, constraints, candidates, events, now }: PortfolioModelInput): string {
  return JSON.stringify({
    today: newYorkDate(now),
    belief: thesis,
    count: constraints.count ?? null,
    namedOnly: constraints.namedOnly,
    named: constraints.named,
    excluded: constraints.exclusions,
    excludeEvents: constraints.excludeEvents,
    candidates: candidates.map(({ symbol, name, assetClass, status, blurb, side }) => ({
      symbol, name, assetClass, venue: status === "spot" ? "spot" : "perp", about: blurb, side,
    })),
    events: events.map((market) => ({ marketId: market.marketId, question: questionOf(market), closes: renderDate(market.closesAt) })),
  });
}

export interface PortfolioModelDeps {
  client: BeliefClient;
  model?: string;
  timeoutMs?: number;
}

/**
 * The model's picks for a belief, read back fail-closed: a symbol outside the candidates, or a market outside the
 * events given, is dropped, never repaired. Throws when the call itself failed, so the caller can fall back to the
 * deterministic engine.
 */
export async function proposePortfolio(input: PortfolioModelInput, deps: PortfolioModelDeps): Promise<ModelProposal> {
  const serviceTier = openAiServiceTier();
  const response = await deps.client.responses.create({
    model: deps.model ?? portfolioModelConfig.model,
    instructions: portfolioInstructions,
    input: renderPortfolioInput(input),
    reasoning: { effort: portfolioModelConfig.reasoningEffort },
    text: { format: zodTextFormat(portfolioOutput, "portfolio") },
    max_output_tokens: portfolioModelConfig.maxOutputTokens,
    prompt_cache_key: portfolioModelConfig.promptCacheKey,
    ...(serviceTier ? { service_tier: serviceTier } : {}),
    store: false,
  }, { timeout: deps.timeoutMs ?? portfolioModelConfig.timeoutMs });

  if (response.status !== "completed") {
    throw new Error(`Portfolio read ${response.status}: ${response.incomplete_details?.reason ?? "no reason given"}`);
  }
  if (response.output.some((item) => item.type === "message" && item.content.some((part) => part.type === "refusal"))) {
    throw new Error("Portfolio read refused");
  }
  let output: unknown;
  try {
    output = JSON.parse(response.output_text);
  } catch {
    throw new Error("Portfolio read returned invalid JSON");
  }
  const parsed = portfolioOutput.safeParse(output);
  if (!parsed.success) throw new Error("Portfolio read returned the wrong shape");

  const allowed = new Set(input.candidates.map(({ symbol }) => symbol));
  const markets = new Set(input.events.map(({ marketId }) => marketId));
  const picks: PortfolioPick[] = [
    ...parsed.data.picks.flatMap((pick): PortfolioPick[] => {
      const symbol = canonicalSymbol(pick.symbol);
      return allowed.has(symbol) ? [{ kind: "asset", symbol, side: pick.side, rationale: pick.rationale }] : [];
    }).slice(0, portfolioModelConfig.maxPicks),
    ...parsed.data.events.flatMap((event): PortfolioPick[] =>
      markets.has(event.marketId) ? [{ kind: "event", marketId: event.marketId, outcome: event.outcome, rationale: event.rationale }] : []),
  ];
  return { name: parsed.data.name, summary: parsed.data.summary, picks, usage: response.usage ?? null };
}
