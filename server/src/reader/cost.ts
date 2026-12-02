import type { ResponseUsage } from "openai/resources/responses/responses";

// USD per 1M tokens, standard tier, short context, from developers.openai.com/api/docs/pricing on 2 Dec 2026.
export const prices: Record<string, { input: number; cached: number; output: number }> = {
  "gpt-6.1-terra": { input: 1, cached: 0.05, output: 5 },
};

// Reporting only, for evals and the CLI; never a money path.
export function usdOf(model: string, usage: ResponseUsage | null): number {
  const price = prices[model];
  if (!price || !usage) return 0;
  const cached = usage.input_tokens_details.cached_tokens;
  return ((usage.input_tokens - cached) * price.input + cached * price.cached + usage.output_tokens * price.output)
    / 1_000_000;
}
