import { MICRO_PER_USD } from "../basket/config.ts";

export const splitConfig = {
  model: "gpt-6.1-terra",
  reasoningEffort: "low",
  maxOutputTokens: 4_000,
  timeoutMs: 60_000,
  // USDC on Solana mainnet: 6 decimals, so one base unit is one micro-USD.
  usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  label: "Bluff",
  maxSeats: 20,
  // How soon after their message with the amount a member's "split 4" may follow it.
  followUpMs: 2 * 60_000,
  // A bare "split 4" seats the members who sent their own words in the group this recently, when they number exactly 4.
  recentSpeakersMs: 24 * 60 * 60_000,
  maxTipBps: 10_000n,
  // The largest bill Bluff splits, in micro-USD.
  maxTotal: 10_000n * MICRO_PER_USD,
  // Well-known programs a payment must never go to: System, Token, Token-2022, Associated Token, Memo v1 and v2.
  programIds: [
    "11111111111111111111111111111111",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo",
    "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  ],
} as const;
