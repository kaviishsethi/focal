import { MICRO_PER_USD } from "../basket/config.ts";

export const billConfig = {
  // USDC on Solana mainnet: 6 decimals, so one base unit is one micro-USD.
  usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  label: "Bluff",
  // The largest bill Bluff sends, in micro-USD.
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
