// The one-time USDC-to-SOL swap that pays for what Privy can't sponsor: Phoenix onboarding and
// Jupiter's order accounts. Jupiter's GET /swap/v2/build returns the instructions (create the
// member's wSOL account, route_v2, close it back to the member); focal compiles them with the
// member as fee payer for a sponsored send. The guard pins the rest (sign.ts). Build-only here.
import { z } from "zod";
import { walletConfig } from "../wallets/config.ts";
import { ASSOCIATED_TOKEN_PROGRAM, JUPITER_SWAP_PROGRAM, TOKEN_PROGRAM, USDC_MINT, WSOL_MINT } from "../wallets/policy.ts";
import { associatedTokenAccount, refusal, stepAccounts } from "../wallets/sign.ts";
import type { SignStep } from "../wallets/sign.ts";
import { compile, computeBudget, toInstruction } from "./chain.ts";
import type { Chain } from "./chain.ts";
import { executionConfig } from "./config.ts";

export const instruction = z.object({
  programId: z.string(),
  accounts: z.array(z.object({ pubkey: z.string(), isSigner: z.boolean(), isWritable: z.boolean() })),
  data: z.string(),
});

export const swapBuild = z.object({
  inputMint: z.literal(USDC_MINT),
  outputMint: z.literal(WSOL_MINT),
  inAmount: z.string().regex(/^\d+$/),
  outAmount: z.string().regex(/^\d+$/),
  swapMode: z.literal("ExactIn"),
  computeBudgetInstructions: z.array(instruction),
  setupInstructions: z.array(instruction),
  swapInstruction: instruction,
  cleanupInstruction: instruction.nullable(),
  otherInstructions: z.array(instruction).max(0),
  addressesByLookupTableAddress: z.record(z.string(), z.array(z.string())).nullable(),
});
export type SwapBuild = z.infer<typeof swapBuild>;

export type SwapApi = (usdcMicros: bigint, taker: string) => Promise<SwapBuild>;

/** Jupiter's swap build API, keyed when JUPITER_API_KEY is set. Retries 429s on the real network. */
export function jupiterSwapApi(fetchImpl: typeof fetch = fetch, apiKey = process.env.JUPITER_API_KEY): SwapApi {
  const retryDelays = fetchImpl === fetch ? [2_500, 4_000, 6_000] : [];
  return async (usdcMicros, taker) => {
    const query = new URLSearchParams({
      inputMint: USDC_MINT, outputMint: WSOL_MINT, amount: String(usdcMicros),
      slippageBps: String(executionConfig.swapSlippageBps), taker,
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
      return swapBuild.parse(await response.json());
    }
  };
}

/** A fresh price for the plan: what $1 of USDC buys in lamports. */
export async function solQuote(api: SwapApi, taker: string): Promise<{ usdcMicros: bigint; lamports: bigint }> {
  const build = await api(1_000_000n, taker);
  return { usdcMicros: BigInt(build.inAmount), lamports: BigInt(build.outAmount) };
}

/** The member's swap of exactly `usdcMicros`, unsigned, ready for a sponsored send. */
export async function buildGasSwap(options: { api: SwapApi; chain: Chain; member: string; usdcMicros: bigint }): Promise<{
  transaction: string;
  lastValidBlockHeight: bigint;
  lamportsOut: bigint;
}> {
  return untilGuardAllows(() => buildGasSwapOnce(options), { step: { kind: "gas" }, amountMicros: options.usdcMicros, member: options.member });
}

const BUILD_ATTEMPTS = 4;

/**
 * Jupiter's router picks a different route per call, and some (a multi-hop through a lookup-table mint,
 * shared_accounts_route_v2) are shapes the guard refuses. Builds until one passes the guard the signer runs,
 * so a refusable route is asked for again instead of failing the call. The guard itself is unchanged.
 */
export async function untilGuardAllows<T extends { transaction: string }>(
  build: () => Promise<T>, allowance: { step: SignStep; amountMicros: bigint; member: string },
): Promise<T> {
  const accounts = await stepAccounts(allowance.member, allowance.step);
  let refused = "";
  for (let attempt = 0; attempt < BUILD_ATTEMPTS; attempt++) {
    const built = await build();
    const reason = refusal(Buffer.from(built.transaction, "base64"), { ...allowance, accounts });
    if (reason === null) return built;
    refused = reason;
  }
  throw new Error(`Jupiter gave no route the guard allows (${refused})`);
}

async function buildGasSwapOnce(options: { api: SwapApi; chain: Chain; member: string; usdcMicros: bigint }): Promise<{
  transaction: string;
  lastValidBlockHeight: bigint;
  lamportsOut: bigint;
}> {
  const { api, chain, member, usdcMicros } = options;
  const build = await api(usdcMicros, member);
  if (BigInt(build.inAmount) !== usdcMicros) throw new Error("Jupiter built a different amount");
  if (build.swapInstruction.programId !== JUPITER_SWAP_PROGRAM) throw new Error("Jupiter built another program");
  if (!build.setupInstructions.every((ix) => ix.programId === ASSOCIATED_TOKEN_PROGRAM)) throw new Error("Unexpected setup");
  if (build.cleanupInstruction && build.cleanupInstruction.programId !== TOKEN_PROGRAM) throw new Error("Unexpected cleanup");

  // Jupiter's priority fee, capped where the guard caps it.
  const price = build.computeBudgetInstructions
    .map((ix) => Buffer.from(ix.data, "base64"))
    .find((data) => data[0] === 3 && data.length === 9)?.readBigUInt64LE(1) ?? 0n;
  const microLamports = price > walletConfig.maxComputeUnitPriceMicroLamports ? walletConfig.maxComputeUnitPriceMicroLamports : price;
  const body = [...build.setupInstructions, build.swapInstruction, ...build.cleanupInstruction ? [build.cleanupInstruction] : []].map(toInstruction);
  const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
  const keepStatic = [USDC_MINT, WSOL_MINT, TOKEN_PROGRAM, await associatedTokenAccount(member, WSOL_MINT), await associatedTokenAccount(member, USDC_MINT)];
  const lookupTables = build.addressesByLookupTableAddress ?? {};
  const withUnits = (units: number) => compile({
    feePayer: member, instructions: [...computeBudget(units, microLamports), ...body], blockhash, lastValidBlockHeight, lookupTables, keepStatic,
  });
  const units = await unitsFor(chain, withUnits(executionConfig.maxComputeUnits), executionConfig.jupiter.fallbackComputeUnits);
  return { transaction: withUnits(units), lastValidBlockHeight, lamportsOut: BigInt(build.outAmount) };
}

/** Simulated units padded by a fifth, capped; or the fallback when simulation can't run. */
export async function unitsFor(chain: Chain, transaction: string, fallback: number): Promise<number> {
  const used = await chain.simulateUnits(transaction);
  if (used === null) return fallback;
  const padded = Number(BigInt(used) * executionConfig.computeUnitPaddingBps / 10_000n);
  return Math.min(Math.max(padded, 1), executionConfig.maxComputeUnits);
}
