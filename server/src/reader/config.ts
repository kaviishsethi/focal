export const readerConfig = {
  model: "gpt-6.1-terra",
  reasoningEffort: "low",
  maxOutputTokens: 4_000,
  timeoutMs: 60_000,
  promptCacheKey: "bluff-belief-reader",
  marketPromptCacheKey: "bluff-market-reader",
  maxTopics: 6,
} as const;
