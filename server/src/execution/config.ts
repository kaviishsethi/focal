// Execution's fixed numbers, each from a measurement in the execution design note (2 Dec 2026), and
// the switches a live test settles. Lamports are bigint; money is micro-USD (USDC base units).
import { MICRO_PER_USD } from "../basket/config.ts";

export const executionConfig = {
  // SOL a member's own wallet must hold for a call (§C3). Rent is 5,080 lamports a byte now.
  lamports: {
    /** Every transaction must leave the wallet at 0 or at least the 0-byte rent exemption. */
    floor: 650_240n,
    /** Jupiter's order and its token account, plus a new position account and the fee (§B2). */
    eventNewPosition: 5_869_500n,
    /** The same without the position account, when the member already holds that side. */
    eventExistingPosition: 4_182_940n,
    /**
     * Phoenix onboarding: the cross trader account's rent plus about 10,000 of fees. Measured at 128
     * positions (8,371,840); 32 positions costs less, unmeasured until T5, so this is the worst case.
     */
    phoenixOnboarding: 8_381_840n,
    /** A new isolated child (280 bytes) and the PhUsd token account, when the member pays the rent. */
    phoenixChild: 2_072_640n,
    tokenAccount: 1_488_440n,
    /** What a top-up adds on top of the need: one more new-position event order. */
    spare: 5_869_500n,
  },
  /** The gas swap's USDC is sized 1% over the quote, so slippage still leaves enough SOL. */
  swapMarginBps: 100n,
  swapSlippageBps: 100,
  /**
   * T1 sets these. gasVia: Jupiter's swap transaction, sponsored, unless Privy won't pay the wSOL
   * account's rent for a wallet with no SOL; then Privy's Swap action (which also needs its "swap"
   * policy rule, once T3b shows its fields). sponsorPaysRent: whether Privy's sponsorship pays the
   * rent a sponsored transaction's instructions ask of the member; until shown, the member's SOL does.
   */
  gasVia: "jupiter" as "jupiter" | "privy_swap",
  sponsorPaysRent: false,
  phoenix: {
    api: "https://perp-api.phoenix.trade",
    /** Phoenix's documented minimum; Bluff only holds isolated positions. */
    maxPositions: 32,
    /** Phoenix's own lookup table, which its app compiles against (§A1). */
    lookupTable: "BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu",
    /** Used when simulation can't run (a wallet with no SOL yet); Phoenix's app sets the same. */
    fallbackComputeUnits: 600_000,
    computeUnitPriceMicroLamports: 50_000n,
  },
  jupiter: {
    swapBuild: "https://api.jup.ag/swap/v2/build",
    fallbackComputeUnits: 400_000,
    /** Jupiter's minimum prediction order (prediction_open-positions.md). */
    minimumDepositMicros: 5n * MICRO_PER_USD,
    /** How far Jupiter's quoted payout may fall short of the requoted leg's before the order stops. */
    payoutToleranceBps: 100n,
  },
  share: { computeUnits: 60_000, computeUnitPriceMicroLamports: 10_000n },
  /** Simulated units are padded by a fifth and capped at Solana's ceiling. */
  computeUnitPaddingBps: 12_000n,
  maxComputeUnits: 1_400_000,
  /** How long to watch for a landing or a keeper fill, and how often (§B1: fills took 5–133 s). */
  landingTimeoutMs: 90_000,
  fillTimeoutMs: 180_000,
  pollMs: 2_000,
} as const;
