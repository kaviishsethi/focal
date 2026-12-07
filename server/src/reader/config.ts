export const readerConfig = {
  model: "gpt-6.1-terra",
  reasoningEffort: "low",
  maxOutputTokens: 4_000,
  timeoutMs: 60_000,
  promptCacheKey: "focal-belief-reader",
  marketPromptCacheKey: "focal-market-reader",
  maxTopics: 6,
} as const;
