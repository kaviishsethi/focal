import { fileURLToPath } from "node:url";
import { PHUSD_MINT, USDC_MINT, WSOL_MINT } from "./policy.ts";

const keysDir = fileURLToPath(new URL("../../../data/keys/", import.meta.url));

export const walletConfig = {
  keysDir,
  /** The P-256 private key that authorises Bluff's signer. Written once by `npm run privy:init`. */
  authorizationKeyPath: `${keysDir}privy-authorization.pem`,
  /** The non-secret IDs of Bluff's key quorum and its one policy. */
  signerIdsPath: `${keysDir}privy.json`,
  /** How long a "call", "pay" or 👍 can be spent against after it arrives. */
  confirmationWindowMs: 10 * 60_000,
  caip2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  /**
   * Mints a basket's transaction may create an associated token account for (CreateIdempotent only):
   * USDC, Phoenix's collateral token and the gas swap's wSOL. A share may create only a USDC account.
   */
  associatedTokenMints: [USDC_MINT, PHUSD_MINT, WSOL_MINT] as readonly string[],
  /**
   * The most a Bluff-signed transaction may bid per compute unit, so it can't burn the member's SOL
   * as fees: at Solana's 1.4M compute unit ceiling this is at most 0.0014 SOL above the base fee.
   */
  maxComputeUnitPriceMicroLamports: 1_000_000n,
  /**
   * The size of the member's Phoenix cross account, which onboarding creates from the member's SOL:
   * Phoenix's documented minimum (1,520 bytes of rent at 32; 128 would cost three times as much).
   */
  phoenixCrossMaxPositions: 32n,
} as const;
