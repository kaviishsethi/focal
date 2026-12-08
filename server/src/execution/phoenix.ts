// Phoenix, for a basket's perp leg (design §A), built with Rise 0.8.2's pure instruction builders
// and no Flight wrapper. Phoenix's HTTP API supplies the exchange's keys, the markets and, for
// onboarding only, the register instructions it then co-signs and broadcasts itself.
//
//   P0 onboarding, once per member: build-register-ixs, signed by the member (signTransaction),
//      sent through send-register-ixs. The member's own SOL pays its fee and rent.
//   P1 open, one sponsored transaction per leg: register the isolated child when the slot is new,
//      sync it from the cross account, create the PhUsd account, Ember-deposit exactly the leg's
//      collateral straight into the child, then a fill-or-kill market order at the leg's limit.
//   P2 close: a reduce-only fill-or-kill order for one basket's lots, then, when nothing else is
//      left in the child, the sweep of its collateral back to the cross account. A child two
//      baskets share keeps the other's lots and collateral. Withdrawing to USDC is left out.
import {
  baseLots,
  buildDepositIxsResolved,
  buildPlaceMarketOrderIx,
  buildRegisterTraderIx,
  buildSyncParentToChildIx,
  buildTransferCollateralChildToParentIx,
  buildWithdrawIxsResolved,
  decodeTrader,
  EMBER_STATE_ADDRESS,
  getEmberVaultAddress,
  getPhoenixInstructionAddresses,
  getPhoenixTraderSubaccountAddress,
  getPhoenixTraderTokenAccountAddress,
  MarginType,
  MAX_SUBACCOUNTS,
  OrderFlags,
  quoteLots,
  SelfTradeBehavior,
  Side,
  ticks,
  toMaxPositions,
} from "@ellipsis-labs/rise";
import { address, type Instruction } from "@solana/kit";
import { z } from "zod";
import type { PerpLeg } from "../basket/index.ts";
import { COMPUTE_BUDGET_PROGRAM, PHOENIX_PROGRAM, PHUSD_MINT, USDC_MINT } from "../wallets/policy.ts";
import type { ApiInstruction } from "./chain.ts";
import { executionConfig } from "./config.ts";
import type { ChildChoice, ChildFact } from "./plan.ts";

const keysSchema = z.object({
  canonicalMint: z.string(),
  globalVault: z.string(),
  perpAssetMap: z.string(),
  globalTraderIndex: z.array(z.string()).min(1),
  activeTraderBuffer: z.array(z.string()).min(1),
  withdrawQueue: z.string().optional(),
});
export type PhoenixKeys = z.infer<typeof keysSchema>;

const marketSchema = z.object({
  symbol: z.string(),
  assetId: z.number().int().nonnegative(),
  marketPubkey: z.string(),
  splinePubkey: z.string(),
  tickSize: z.number().int().positive(),
  baseLotsDecimals: z.number().int(),
});
export type PhoenixMarket = z.infer<typeof marketSchema>;

const metaSchema = z.object({ pubkey: z.string(), isSigner: z.boolean(), isWritable: z.boolean() });
const registerSchema = z.object({
  instructions: z.array(z.object({ programId: z.string(), keys: z.array(metaSchema), data: z.array(z.number().int().min(0).max(255)) })),
  traderPda: z.string(),
  includeRegisterTrader: z.boolean(),
});

/** What send-register-ixs said: Phoenix's signature, a refusal, or no answer at all. */
export type RegisterSend = { kind: "sent"; signature: string } | { kind: "refused"; status: number } | { kind: "no_response" };

export interface PhoenixApi {
  keys(): Promise<PhoenixKeys>;
  markets(): Promise<PhoenixMarket[]>;
  buildRegister(member: string): Promise<{ instructions: ApiInstruction[]; traderPda: string; includeRegisterTrader: boolean }>;
  sendRegister(member: string, signedTransaction: string): Promise<RegisterSend>;
}

export function phoenixApi(fetchImpl: typeof fetch = fetch, base: string = executionConfig.phoenix.api): PhoenixApi {
  const call = async (method: "GET" | "POST", path: string, body?: unknown) => fetchImpl(base + path, {
    method,
    redirect: "error",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const json = async (method: "GET" | "POST", path: string, body?: unknown) => {
    const response = await call(method, path, body);
    if (!response.ok) throw new Error(`Phoenix ${path} failed with ${response.status}`);
    return response.json() as Promise<unknown>;
  };
  const register = (member: string) => ({ traderAuthority: member, txFeePayer: member, maxPositions: executionConfig.phoenix.maxPositions });
  return {
    keys: async () => keysSchema.parse(await json("GET", "/v1/view/exchange/keys")),
    markets: async () => z.array(marketSchema.passthrough()).parse(await json("GET", "/v1/view/exchange/markets")),
    buildRegister: async (member) => registerSchema.parse(await json("POST", "/v1/exchange/build-register-ixs", register(member))),
    async sendRegister(member, signedTransaction) {
      let response: Response;
      try {
        response = await call("POST", "/v1/exchange/send-register-ixs", {
          ...register(member), transaction: signedTransaction, traderPdaIndex: 0, traderSubaccountIndex: 0,
        });
      } catch {
        return { kind: "no_response" };
      }
      if (!response.ok) return { kind: "refused", status: response.status };
      const parsed = z.object({ signature: z.string() }).safeParse(await response.json().catch(() => undefined));
      return parsed.success ? { kind: "sent", signature: parsed.data.signature } : { kind: "no_response" };
    },
  };
}

/** Onboarding's instructions must be Phoenix's own (and compute budget), nothing else. */
export function checkRegister(instructions: readonly ApiInstruction[]): void {
  if (!instructions.length || !instructions.every((ix) => ix.programId === PHOENIX_PROGRAM || ix.programId === COMPUTE_BUDGET_PROGRAM)) {
    throw new Error("Phoenix's register instructions call another program");
  }
}

export const traderAccount = (member: string, subaccountIndex: number) =>
  getPhoenixTraderSubaccountAddress({ authority: address(member) as never, traderPdaIndex: 0, subaccountIndex }) as Promise<string>;

/** The member's cross account (subaccount 0) and every isolated slot, 1 to MAX_SUBACCOUNTS. */
export async function traderAccounts(member: string): Promise<{ cross: string; children: string[] }> {
  const all = await Promise.all(Array.from({ length: MAX_SUBACCOUNTS + 1 }, (_, i) => traderAccount(member, i)));
  return { cross: all[0]!, children: all.slice(1) };
}

const isolatedMaxPositions = toMaxPositions(MarginType.Isolated);

/** What each isolated slot holds, from its account data (null when the slot isn't registered). */
export function childFacts(datas: readonly (Uint8Array | null)[]): ChildFact[] {
  return datas.map((data, i) => {
    const index = i + 1;
    if (!data) return { index, exists: false, isolated: false, positions: [] };
    try {
      const trader = decodeTrader(data);
      return {
        index,
        exists: true,
        isolated: trader.maxPositions === isolatedMaxPositions,
        positions: trader.positions.entries.map(({ key, value }) => ({ assetId: Number(key), baseLots: BigInt(value.baseLotPosition) })),
      };
    } catch {
      // Registered but undecodable: never reuse or re-register it.
      return { index, exists: true, isolated: false, positions: [] };
    }
  });
}

/** The leg's price limit in Phoenix ticks. sizePerp aligns it to a tick, so this divides exactly. */
export function priceInTicks(leg: Pick<PerpLeg, "priceLimit">, market: Pick<PhoenixMarket, "tickSize" | "baseLotsDecimals">): bigint {
  const tick = BigInt(market.tickSize) * 10n ** BigInt(market.baseLotsDecimals);
  if (leg.priceLimit <= 0n || leg.priceLimit % tick !== 0n) throw new Error("The leg's price limit isn't on a tick");
  return leg.priceLimit / tick;
}

/** P1's instructions, after the compute budget, in Phoenix's own app's order. */
export async function openInstructions(options: {
  member: string;
  keys: PhoenixKeys;
  market: PhoenixMarket;
  leg: PerpLeg;
  child: ChildChoice;
}): Promise<Instruction[]> {
  const { member, keys, market, leg, child } = options;
  if (keys.canonicalMint !== PHUSD_MINT) throw new Error("Phoenix's collateral mint changed");
  if (market.symbol !== leg.symbol) throw new Error("The market isn't the leg's");
  const { programAddress, logAuthorityAddress, globalConfigurationAddress } = getPhoenixInstructionAddresses({});
  const authority = address(member) as never;
  const [cross, childAccount, usdcAccount, phusdAccount, emberVault] = await Promise.all([
    traderAccount(member, 0), traderAccount(member, child.index),
    getPhoenixTraderTokenAccountAddress(authority, address(USDC_MINT) as never),
    getPhoenixTraderTokenAccountAddress(authority, address(PHUSD_MINT) as never),
    getEmberVaultAddress(),
  ]);
  const as = <T>(value: unknown) => value as T;
  const instructions: Instruction[] = [];
  if (child.register) {
    instructions.push(buildRegisterTraderIx({
      payer: authority, trader: authority, traderAccount: as(childAccount), maxPositions: BigInt(isolatedMaxPositions),
      traderPdaIndex: 0, traderSubaccountIndex: child.index,
    }) as Instruction);
  }
  instructions.push(buildSyncParentToChildIx({
    traderWallet: address(member), parentTraderAccount: as(cross), childTraderAccount: as(childAccount),
    globalTraderIndex: as(keys.globalTraderIndex.map((a) => address(a))),
  }) as Instruction);
  const deposit = buildDepositIxsResolved({
    feePayer: authority,
    exchange: {
      phoenixProgramAddress: as(programAddress), logAuthorityAddress: as(logAuthorityAddress),
      globalConfigurationAddress: as(globalConfigurationAddress), canonicalMint: as(address(PHUSD_MINT)), usdcMint: as(address(USDC_MINT)),
      globalVault: as(address(keys.globalVault)), globalTraderIndex: as(keys.globalTraderIndex.map((a) => address(a))),
      activeTraderBuffer: as(keys.activeTraderBuffer.map((a) => address(a))), emberState: as(address(EMBER_STATE_ADDRESS)),
      emberVault: as(emberVault),
    },
    trader: { authority, traderAccount: as(childAccount), usdcTokenAccount: as(usdcAccount), phoenixTokenAccount: as(phusdAccount) },
    // Micro-USD is USDC's base unit, which Ember converts one for one (T6 checks).
    amount: leg.collateral,
  });
  instructions.push(...deposit.instructions as Instruction[]);
  const lots = baseLots(leg.numBaseLots);
  instructions.push(buildPlaceMarketOrderIx({
    trader: authority, traderAccount: as(childAccount), perpAssetMap: as(address(keys.perpAssetMap)),
    orderbook: as(address(market.marketPubkey)), splineCollection: as(address(market.splinePubkey)),
    activeTraderBuffer: as(keys.activeTraderBuffer.map((a) => address(a))), globalTraderIndex: as(keys.globalTraderIndex.map((a) => address(a))),
    orderPacket: {
      side: leg.side === "long" ? Side.Bid : Side.Ask,
      priceInTicks: ticks(priceInTicks(leg, market)),
      numBaseLots: lots,
      numQuoteLots: null,
      // Fill or kill: all of it at the limit or better, or the whole transaction reverts, deposit included.
      minBaseLotsToFill: lots,
      minQuoteLotsToFill: quoteLots(1),
      selfTradeBehavior: SelfTradeBehavior.Abort,
      matchLimit: null,
      clientOrderId: 0n,
      lastValidSlot: null,
      orderFlags: OrderFlags.None,
      cancelExisting: false,
    },
  }) as Instruction);
  return instructions;
}

/**
 * P2: close `positionLots` of a child's position at `priceLimit` or better, then (unless `sweep` is
 * false, for a child another basket still holds lots in) sweep its collateral to cross.
 */
export async function closeInstructions(options: {
  member: string;
  keys: PhoenixKeys;
  market: PhoenixMarket;
  childIndex: number;
  /** The signed lots to close: positive long, negative short. */
  positionLots: bigint;
  priceLimit: bigint;
  /** Sweep the child's collateral back to cross; only when these are the child's last lots. Default true. */
  sweep?: boolean;
}): Promise<Instruction[]> {
  const { member, keys, market, childIndex, positionLots, priceLimit, sweep = true } = options;
  if (positionLots === 0n) throw new Error("Nothing to close");
  const authority = address(member) as never;
  const as = <T>(value: unknown) => value as T;
  const [cross, childAccount] = await Promise.all([traderAccount(member, 0), traderAccount(member, childIndex)]);
  const lots = baseLots(positionLots < 0n ? -positionLots : positionLots);
  const arrays = {
    activeTraderBuffer: as<never>(keys.activeTraderBuffer.map((a) => address(a))),
    globalTraderIndex: as<never>(keys.globalTraderIndex.map((a) => address(a))),
  };
  const order = buildPlaceMarketOrderIx({
    trader: authority, traderAccount: as(childAccount), perpAssetMap: as(address(keys.perpAssetMap)),
    orderbook: as(address(market.marketPubkey)), splineCollection: as(address(market.splinePubkey)), ...arrays,
    orderPacket: {
      side: positionLots > 0n ? Side.Ask : Side.Bid,
      priceInTicks: ticks(priceInTicks({ priceLimit }, market)),
      numBaseLots: lots,
      numQuoteLots: null,
      minBaseLotsToFill: lots,
      minQuoteLotsToFill: quoteLots(1),
      selfTradeBehavior: SelfTradeBehavior.Abort,
      matchLimit: null,
      clientOrderId: 0n,
      lastValidSlot: null,
      orderFlags: OrderFlags.ReduceOnly,
      cancelExisting: false,
    },
  }) as Instruction;
  if (!sweep) return [order];
  return [order, buildTransferCollateralChildToParentIx({
    trader: authority, childTraderAccount: as(childAccount), parentTraderAccount: as(cross), perpAssetMap: as(address(keys.perpAssetMap)), ...arrays,
  }) as Instruction];
}

/** Free collateral sitting in the member's Phoenix cross account (subaccount 0), or 0 when unreadable or holding positions. */
export function crossCollateral(data: Uint8Array | null): bigint {
  if (!data) return 0n;
  try {
    const trader = decodeTrader(data);
    if (trader.positions.entries.some(({ value }) => BigInt(value.baseLotPosition) !== 0n)) return 0n;
    return trader.state.quoteLotCollateral > 0n ? trader.state.quoteLotCollateral : 0n;
  } catch {
    return 0n;
  }
}

/**
 * Withdraws `amount` micro-USD from the member's Phoenix cross account straight back to USDC in
 * their wallet (withdrawFunds -> PhUsd ATA -> Ember withdraw -> USDC ATA). Skips SPL Approve since
 * the member signs Ember withdraw directly.
 */
export async function withdrawInstructions(options: {
  member: string;
  keys: PhoenixKeys;
  amount: bigint;
}): Promise<Instruction[]> {
  const { member, keys, amount } = options;
  if (amount <= 0n) throw new Error("Nothing to withdraw");
  if (!keys.withdrawQueue) throw new Error("Phoenix withdrawQueue missing");
  const { programAddress, logAuthorityAddress, globalConfigurationAddress } = getPhoenixInstructionAddresses({});
  const authority = address(member) as never;
  const as = <T>(value: unknown) => value as T;
  const [cross, usdcAccount, phusdAccount, emberVault] = await Promise.all([
    traderAccount(member, 0),
    getPhoenixTraderTokenAccountAddress(authority, address(USDC_MINT) as never),
    getPhoenixTraderTokenAccountAddress(authority, address(PHUSD_MINT) as never),
    getEmberVaultAddress(),
  ]);
  const built = buildWithdrawIxsResolved({
    feePayer: authority,
    exchange: {
      phoenixProgramAddress: as(programAddress), logAuthorityAddress: as(logAuthorityAddress),
      globalConfigurationAddress: as(globalConfigurationAddress), canonicalMint: as(address(PHUSD_MINT)), usdcMint: as(address(USDC_MINT)),
      perpAssetMap: as(address(keys.perpAssetMap)), globalVault: as(address(keys.globalVault)),
      withdrawQueue: as(address(keys.withdrawQueue)),
      globalTraderIndex: as(keys.globalTraderIndex.map((a) => address(a))),
      activeTraderBuffer: as(keys.activeTraderBuffer.map((a) => address(a))),
      emberState: as(address(EMBER_STATE_ADDRESS)), emberVault: as(emberVault),
    },
    trader: {
      authority, traderAccount: as(cross), phoenixTokenAccount: as(phusdAccount), usdcTokenAccount: as(usdcAccount),
    },
    amount,
  });
  return [
    built.named.createPhoenixAta,
    built.named.createUsdcAta,
    built.named.withdrawFunds,
    built.named.emberWithdraw,
  ] as Instruction[];
}

