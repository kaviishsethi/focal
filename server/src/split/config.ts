export const splitConfig = {
  model: "gpt-6.2-sol",
  reasoningEffort: "low",
  maxOutputTokens: 4_000,
  timeoutMs: 60_000,
  // USDC on Solana mainnet: 6 decimals, so one base unit is one micro-USD.
  usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  label: "Bluff",
  maxSeats: 20,
  maxTipBps: 10_000n,
} as const;
