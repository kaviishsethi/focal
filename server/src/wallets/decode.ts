// The USDC amounts inside the venue instructions a basket signs. Each moves USDC from the member
// inside a CPI, where a top-level TransferChecked count can't see it, so the guard decodes them:
//   - Ember deposit (USDC to Phoenix collateral): sha256("global:deposit")[0..8], then amount u64.
//   - Jupiter prediction CreateOrder2: 96ed113d3bc07c34, two Borsh strings (u32 length + bytes): the
//     order ID and the hashed market ID, then isYes u8, isBuy u8, contractsMicro u64, maxPriceMicro u64,
//     deposit u64, then trailing options. The recorded orders bear the strings out: the order account
//     is PDA("order", owner, order ID) and the position PDA("position", market hash, owner, isYes).
//   - Jupiter swap route_v2: bb64facc31c4af14, in_amount u64, quoted_out_amount u64, then the route.
// Each returns null when the data isn't exactly that instruction, so the guard refuses it.
import { createHash } from "node:crypto";
import {
  buildOnboardTraderDelegatedIx, DISCRIMINANTS, getPlaceMarketOrderDecoder, getPlaceMarketOrderEncoder, OrderFlags,
} from "@ellipsis-labs/rise";

/** Instruction data as @solana/kit decodes it (a read-only Uint8Array). */
type Bytes = ArrayLike<number> & Pick<Uint8Array, "buffer" | "byteOffset" | "byteLength">;

const discriminator = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const hex = (text: string) => Uint8Array.from(Buffer.from(text, "hex"));

export const EMBER_DEPOSIT = discriminator("deposit");
export const EMBER_WITHDRAW = discriminator("withdraw");
export const CREATE_ORDER_2 = hex("96ed113d3bc07c34");
export const ROUTE_V2 = discriminator("route_v2");

const startsWith = (data: Bytes, prefix: Uint8Array) => data.length >= prefix.length && prefix.every((byte, i) => data[i] === byte);
const view = (data: Bytes) => new DataView(data.buffer, data.byteOffset, data.byteLength);

/** Ember deposit's USDC amount. Its data is exactly the discriminator and the amount. */
export function emberDepositAmount(data: Bytes): bigint | null {
  if (data.length !== 16 || !startsWith(data, EMBER_DEPOSIT)) return null;
  return view(data).getBigUint64(8, true);
}

/** Ember withdraw's PhUsd-to-USDC amount: discriminator, Some(1) tag, and amount u64. */
export function emberWithdrawAmount(data: Bytes): bigint | null {
  if (data.length !== 17 || !startsWith(data, EMBER_WITHDRAW) || data[8] !== 1) return null;
  return view(data).getBigUint64(9, true);
}

export interface CreateOrder2 {
  orderId: string;
  marketIdHash: string;
  isYes: boolean;
  isBuy: boolean;
  contractsMicro: bigint;
  maxPriceMicro: bigint;
  depositMicros: bigint;
}

/** Jupiter's CreateOrder2, read field by field; the deposit sits after two variable-length strings. */
export function createOrder2(data: Bytes): CreateOrder2 | null {
  if (!startsWith(data, CREATE_ORDER_2)) return null;
  const bytes = view(data);
  let offset = 8;
  const strings: string[] = [];
  for (let i = 0; i < 2; i++) {
    if (offset + 4 > data.length) return null;
    const length = bytes.getUint32(offset, true);
    if (offset + 4 + length > data.length) return null;
    strings.push(Buffer.from(Uint8Array.from(data as ArrayLike<number>).subarray(offset + 4, offset + 4 + length)).toString("utf8"));
    offset += 4 + length;
  }
  if (offset + 2 + 24 > data.length) return null;
  const isYes = data[offset]!;
  const isBuy = data[offset + 1]!;
  if (isYes > 1 || isBuy > 1) return null;
  offset += 2;
  return {
    orderId: strings[0]!,
    marketIdHash: strings[1]!,
    isYes: isYes === 1,
    isBuy: isBuy === 1,
    contractsMicro: bytes.getBigUint64(offset, true),
    maxPriceMicro: bytes.getBigUint64(offset + 8, true),
    depositMicros: bytes.getBigUint64(offset + 16, true),
  };
}

/** route_v2's in_amount: what the swap takes from the source token account. */
export function routeV2InAmount(data: Bytes): bigint | null {
  if (data.length < 24 || !startsWith(data, ROUTE_V2)) return null;
  return view(data).getBigUint64(8, true);
}

// ---------------------------------------------------------------------------------------------
// Phoenix: what each instruction a focal step builds is, by discriminator and exact data. Accounts
// are checked by the guard (sign.ts), which knows the member's own trader and token accounts.

const phoenixDiscriminator = (name: keyof typeof DISCRIMINANTS) => {
  const value = DISCRIMINANTS[name];
  if (!value) throw new Error(`Rise has no ${name} discriminator`);
  return value;
};
const PHOENIX = {
  registerTrader: phoenixDiscriminator("REGISTER_TRADER"),
  sync: phoenixDiscriminator("SYNC_PARENT_TO_CHILD"),
  depositFunds: phoenixDiscriminator("DEPOSIT_FUNDS"),
  withdrawFunds: phoenixDiscriminator("WITHDRAW_FUNDS"),
  placeMarketOrder: phoenixDiscriminator("PLACE_MARKET_ORDER"),
  sweep: phoenixDiscriminator("TRANSFER_COLLATERAL_CHILD_TO_PARENT"),
} as const;

/**
 * The exact data of Phoenix's onboarding instruction: set_trader_capabilities_delegated granting
 * every trading capability. It takes no arguments, so its bytes never vary.
 */
const ONBOARD_DATA = (() => {
  const any = "11111111111111111111111111111111" as never;
  return buildOnboardTraderDelegatedIx({ authority: any, permissionAccount: any, traderAccount: any, globalTraderIndex: [any], activeTraderBuffer: [any] }).data;
})();

export type PhoenixCall =
  | { name: "register_trader"; maxPositions: bigint; pdaIndex: number; subaccount: number }
  | { name: "onboard" }
  | { name: "sync" }
  | { name: "deposit_funds"; amount: bigint }
  | { name: "withdraw_funds"; amount: bigint }
  | { name: "place_market_order"; reduceOnly: boolean }
  | { name: "sweep" };

const equal = (a: Bytes, b: ArrayLike<number>) => a.length === b.length && Array.from(b).every((byte, i) => a[i] === byte);

/** One of the Phoenix instructions focal builds, or null for anything else (any other instruction, or extra bytes). */
export function phoenixCall(data: Bytes): PhoenixCall | null {
  if (data.length === 18 && startsWith(data, PHOENIX.registerTrader)) {
    return { name: "register_trader", maxPositions: view(data).getBigUint64(8, true), pdaIndex: data[16]!, subaccount: data[17]! };
  }
  if (equal(data, ONBOARD_DATA)) return { name: "onboard" };
  if (data.length === 8 && startsWith(data, PHOENIX.sync)) return { name: "sync" };
  if (data.length === 16 && startsWith(data, PHOENIX.depositFunds)) return { name: "deposit_funds", amount: view(data).getBigUint64(8, true) };
  if (data.length === 16 && startsWith(data, PHOENIX.withdrawFunds)) return { name: "withdraw_funds", amount: view(data).getBigUint64(8, true) };
  if (data.length === 8 && startsWith(data, PHOENIX.sweep)) return { name: "sweep" };
  if (startsWith(data, PHOENIX.placeMarketOrder)) {
    try {
      const bytes = Uint8Array.from(data as ArrayLike<number>);
      const packet = getPlaceMarketOrderDecoder().decode(bytes);
      if (!equal(bytes, getPlaceMarketOrderEncoder().encode(packet))) return null;
      return { name: "place_market_order", reduceOnly: (Number(packet.orderFlags) & OrderFlags.ReduceOnly) !== 0 };
    } catch {
      return null;
    }
  }
  return null;
}
