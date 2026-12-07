export type OpenAiServiceTier = "auto" | "default" | "flex" | "priority";

const validServiceTiers = new Set<string>(["auto", "default", "flex", "priority"]);

/** Optional OpenAI Responses API service_tier from OPENAI_SERVICE_TIER (e.g. "priority" for fast mode). */
export function openAiServiceTier(env: NodeJS.ProcessEnv = process.env): OpenAiServiceTier | undefined {
  const raw = env.OPENAI_SERVICE_TIER?.trim().toLowerCase();
  return raw && validServiceTiers.has(raw) ? (raw as OpenAiServiceTier) : undefined;
}

export const readerConfig = {
  model: "gpt-6.1-terra",
  reasoningEffort: "low",
  maxOutputTokens: 4_000,
  timeoutMs: 60_000,
  promptCacheKey: "focal-belief-reader",
  marketPromptCacheKey: "focal-market-reader",
  maxTopics: 6,
} as const;
