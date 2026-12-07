// Execution's fixed numbers, each from a measurement in the execution design note (2 Dec 2026), and
// the switches a live test settles. Lamports are bigint; money is micro-USD (USDC base units).
import { walletConfig } from "../wallets/config.ts";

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
     * Phoenix onboarding: the cross trader account's rent plus about 10,000 of fees. T0 simulated
     * it: at 32 positions the account is 1,520 bytes, 8,371,840 lamports (128 would be 27,879,040).
     */
    phoenixOnboarding: 8_381_840n,
    /** A new isolated child (280 bytes) and the PhUsd token account, when the member pays the rent. */
    phoenixChild: 2_072_640n,
    tokenAccount: 1_488_440n,
  },
  /**
   * The gas swap buys this call's SOL need plus this much of it again, for fees. No spare order: a
   * later call that runs short tops up inside its own amount.
   */
  feeBufferBps: 1_000n,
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
    /** The cross account's size, which the guard pins too; Bluff only holds isolated positions. */
    maxPositions: Number(walletConfig.phoenixCrossMaxPositions),
    /** Phoenix's own lookup table, which its app compiles against (§A1). */
    lookupTable: "BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu",
    /** Used when simulation can't run (a wallet with no SOL yet); Phoenix's app sets the same. */
    fallbackComputeUnits: 600_000,
    computeUnitPriceMicroLamports: 50_000n,
  },
  /** Spot buys and sells through the same swap build (spot.ts). */
  spot: {
    slippageBps: 100,
    /**
     * How far Jupiter's quote may fall short of the requoted price before a swap stops: a buy's tokens out against
     * what the leg's USDC buys at its price, a sale's USDC out against the tokens at the token's price.
     */
    quoteToleranceBps: 200n,
  },
  jupiter: {
    swapBuild: "https://api.jup.ag/swap/v2/build",
    fallbackComputeUnits: 400_000,
    /** How far Jupiter's quoted payout may fall short of the requoted leg's before the order stops. */
    payoutToleranceBps: 100n,
  },
  /** Simulated units are padded by a fifth and capped at Solana's ceiling. */
  computeUnitPaddingBps: 12_000n,
  maxComputeUnits: 1_400_000,
  /** How long to watch for a landing or a keeper fill, and how often (§B1: fills took 5–133 s). */
  landingTimeoutMs: 90_000,
  fillTimeoutMs: 180_000,
  pollMs: 2_000,
} as const;
