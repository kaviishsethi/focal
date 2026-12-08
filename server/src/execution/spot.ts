// Spot buys and sells of the allowlisted SPL tokens (venues/spot.ts), through the same Jupiter
// GET /swap/v2/build the gas swap uses (gas.ts): USDC into the token for a call's spot leg, the token
// back into USDC for its close. Jupiter returns the instructions (create the member's account for the
// output, route_v2); focal compiles them with the member as fee payer for a sponsored send. Wrapped
// SOL stays wrapped (wrapAndUnwrapSol=false), so a SOL holding is a token account a sale can swap
// back, and nothing is cleaned up after the route. The guard pins the rest (sign.ts jupiter_spot_buy
// and jupiter_spot_sell). Build-only here.
import { z } from "zod";
import { BPS } from "../basket/config.ts";
import { tokensFor } from "../basket/index.ts";
import type { SpotLeg } from "../basket/index.ts";
import { spotToken } from "../venues/spot.ts";
import { walletConfig } from "../wallets/config.ts";
import { ASSOCIATED_TOKEN_PROGRAM, JUPITER_SWAP_PROGRAM, JUPUSD_MINT, TOKEN_PROGRAM, USDC_MINT, WSOL_MINT } from "../wallets/policy.ts";
import { associatedTokenAccount } from "../wallets/sign.ts";
import { compile, computeBudget, toInstruction } from "./chain.ts";
import type { Chain } from "./chain.ts";
import { executionConfig } from "./config.ts";
import { swapBuild, unitsFor, untilGuardAllows } from "./gas.ts";

const spotBuild = swapBuild.extend({ inputMint: z.string(), outputMint: z.string() });
export type SpotSwapBuild = z.infer<typeof spotBuild>;

export interface SpotSwapRequest {
  inputMint: string;
  outputMint: string;
  /** Base units of the input token, exact in. */
  amount: bigint;
  taker: string;
}

export type SpotSwapApi = (request: SpotSwapRequest) => Promise<SpotSwapBuild>;

/** Jupiter's swap build API for a spot swap, keyed when JUPITER_API_KEY is set. Retries 429s on the real network. */
export function jupiterSpotSwapApi(fetchImpl: typeof fetch = fetch, apiKey = process.env.JUPITER_API_KEY): SpotSwapApi {
  const retryDelays = fetchImpl === fetch ? [2_500, 4_000, 6_000] : [];
  return async ({ inputMint, outputMint, amount, taker }) => {
    const query = new URLSearchParams({
      inputMint, outputMint, amount: String(amount), slippageBps: String(executionConfig.spot.slippageBps), taker, wrapAndUnwrapSol: "false",
    });
    for (let attempt = 0; ; attempt++) {
      const response = await fetchImpl(`${executionConfig.jupiter.swapBuild}?${query}`, {
        headers: apiKey ? { "x-api-key": apiKey } : {}, redirect: "error", signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 429 && attempt < retryDelays.length) {
        await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]!));
        continue;
      }
      if (!response.ok) throw new Error(`Jupiter swap build failed with ${response.status}`);
      return spotBuild.parse(await response.json());
    }
  };
}

export interface BuiltSpotSwap {
  transaction: string;
  lastValidBlockHeight: bigint;
  /** Jupiter's quote: what goes in (exactly the request) and what it expects out, in base units. */
  inAmount: bigint;
  outAmount: bigint;
}

/** An allowlisted spot mint, or a throw: USDC itself and every other mint are refused before anything is built. */
function allowlisted(mint: string): void {
  if (mint === USDC_MINT || !spotToken(mint)) throw new Error("Not an allowlisted spot mint");
}

async function buildSwap(api: SpotSwapApi, chain: Chain, member: string, request: Omit<SpotSwapRequest, "taker">): Promise<BuiltSpotSwap> {
  const build = await api({ ...request, taker: member });
  if (build.inputMint !== request.inputMint || build.outputMint !== request.outputMint) throw new Error("Jupiter built other mints");
  if (BigInt(build.inAmount) !== request.amount) throw new Error("Jupiter built a different amount");
  if (build.swapInstruction.programId !== JUPITER_SWAP_PROGRAM) throw new Error("Jupiter built another program");
  if (!build.setupInstructions.every((ix) => ix.programId === ASSOCIATED_TOKEN_PROGRAM)) throw new Error("Unexpected setup");
  if (build.cleanupInstruction) throw new Error("Unexpected cleanup");

  // Jupiter's priority fee, capped where the guard caps it.
  const price = build.computeBudgetInstructions
    .map((ix) => Buffer.from(ix.data, "base64"))
    .find((data) => data[0] === 3 && data.length === 9)?.readBigUInt64LE(1) ?? 0n;
  const microLamports = price > walletConfig.maxComputeUnitPriceMicroLamports ? walletConfig.maxComputeUnitPriceMicroLamports : price;
  const body = [...build.setupInstructions, build.swapInstruction].map(toInstruction);
  const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
  const mints = [request.inputMint, request.outputMint];
  const tokenPrograms = [...new Set([TOKEN_PROGRAM, ...mints.map((mint) => spotToken(mint)?.tokenProgram ?? TOKEN_PROGRAM)])];
  const keepStatic = [
    ...mints,
    WSOL_MINT,
    ...tokenPrograms,
    ...await Promise.all(mints.map((mint) => associatedTokenAccount(member, mint, spotToken(mint)?.tokenProgram))),
    await associatedTokenAccount(member, WSOL_MINT, TOKEN_PROGRAM),
  ];
  const lookupTables = build.addressesByLookupTableAddress ?? {};
  const withUnits = (units: number) => compile({
    feePayer: member, instructions: [...computeBudget(units, microLamports), ...body], blockhash, lastValidBlockHeight, lookupTables, keepStatic,
  });
  const units = await unitsFor(chain, withUnits(executionConfig.maxComputeUnits), executionConfig.jupiter.fallbackComputeUnits);
  return { transaction: withUnits(units), lastValidBlockHeight, inAmount: BigInt(build.inAmount), outAmount: BigInt(build.outAmount) };
}

/** The member's buy of `mint` with exactly `usdcMicros`, unsigned, ready for a sponsored send. */
export async function buildSpotBuy(options: { api: SpotSwapApi; chain: Chain; member: string; mint: string; usdcMicros: bigint }): Promise<BuiltSpotSwap> {
  const { api, chain, member, mint, usdcMicros } = options;
  allowlisted(mint);
  if (usdcMicros <= 0n) throw new Error("A spot buy spends something");
  return untilGuardAllows(() => buildSwap(api, chain, member, { inputMint: USDC_MINT, outputMint: mint, amount: usdcMicros }),
    { step: { kind: "jupiter_spot_buy", mint }, amountMicros: usdcMicros, member });
}

/** The member's sale of exactly `tokensAtomic` of `mint` back to USDC, unsigned, ready for a sponsored send. */
export async function buildSpotSell(options: { api: SpotSwapApi; chain: Chain; member: string; mint: string; tokensAtomic: bigint }): Promise<BuiltSpotSwap> {
  const { api, chain, member, mint, tokensAtomic } = options;
  allowlisted(mint);
  if (tokensAtomic <= 0n) throw new Error("A spot sale sells something");
  return untilGuardAllows(() => buildSwap(api, chain, member, { inputMint: mint, outputMint: USDC_MINT, amount: tokensAtomic }),
    { step: { kind: "jupiter_spot_sell", mint }, amountMicros: 0n, member });
}

/** Swaps Jupiter prediction's JupUSD payout back to USDC in the member's wallet. */
export async function buildJupUsdToUsdc(options: { api: SpotSwapApi; chain: Chain; member: string; amount: bigint }): Promise<BuiltSpotSwap> {
  const { api, chain, member, amount } = options;
  if (amount <= 0n) throw new Error("Nothing to swap");
  return untilGuardAllows(() => buildSwap(api, chain, member, { inputMint: JUPUSD_MINT, outputMint: USDC_MINT, amount }),
    { step: { kind: "jupiter_jupusd_sell" }, amountMicros: 0n, member });
}

const short = (amount: bigint) => amount * (BPS - executionConfig.spot.quoteToleranceBps) / BPS;

/**
 * Whether Jupiter's quote for a buy is close enough to the leg's price: its tokens out at least what the leg's USDC
 * buys a micro-dollar above the quoted price (the price is rounded down), less the tolerance.
 */
export function buyQuoteHolds(leg: Pick<SpotLeg, "usdcMicros" | "entryPriceMicros" | "decimals">, outAmount: bigint): boolean {
  return outAmount >= short(tokensFor(leg.usdcMicros, leg.entryPriceMicros + 1n, leg.decimals));
}

/** Whether Jupiter's quote for a sale is close enough to the price: its USDC out at least the tokens' worth, less the tolerance. */
export function sellQuoteHolds(tokensAtomic: bigint, priceMicros: bigint, decimals: number, outAmount: bigint): boolean {
  return outAmount >= short(tokensAtomic * priceMicros / 10n ** BigInt(decimals));
}
