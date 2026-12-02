// The USDC amounts inside the venue instructions a basket signs. Each moves USDC from the member
// inside a CPI, where a top-level TransferChecked count can't see it, so the guard decodes them:
//   - Ember deposit (USDC to Phoenix collateral): sha256("global:deposit")[0..8], then amount u64.
//   - Jupiter prediction CreateOrder2: 96ed113d3bc07c34, two Borsh strings (u32 length + bytes),
//     isYes u8, isBuy u8, contractsMicro u64, maxPriceMicro u64, deposit u64, then trailing options.
//   - Jupiter swap route_v2: bb64facc31c4af14, in_amount u64, quoted_out_amount u64, then the route.
// Each returns null when the data isn't exactly that instruction, so the guard refuses it.
import { createHash } from "node:crypto";

/** Instruction data as @solana/kit decodes it (a read-only Uint8Array). */
type Bytes = ArrayLike<number> & Pick<Uint8Array, "buffer" | "byteOffset" | "byteLength">;

const discriminator = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const hex = (text: string) => Uint8Array.from(Buffer.from(text, "hex"));

export const EMBER_DEPOSIT = discriminator("deposit");
export const CREATE_ORDER_2 = hex("96ed113d3bc07c34");
export const ROUTE_V2 = discriminator("route_v2");

const startsWith = (data: Bytes, prefix: Uint8Array) => data.length >= prefix.length && prefix.every((byte, i) => data[i] === byte);
const view = (data: Bytes) => new DataView(data.buffer, data.byteOffset, data.byteLength);

/** Ember deposit's USDC amount. Its data is exactly the discriminator and the amount. */
export function emberDepositAmount(data: Bytes): bigint | null {
  if (data.length !== 16 || !startsWith(data, EMBER_DEPOSIT)) return null;
  return view(data).getBigUint64(8, true);
}

export interface CreateOrder2 {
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
  for (let i = 0; i < 2; i++) {
    if (offset + 4 > data.length) return null;
    const length = bytes.getUint32(offset, true);
    offset += 4 + length;
  }
  if (offset + 2 + 24 > data.length) return null;
  const isYes = data[offset]!;
  const isBuy = data[offset + 1]!;
  if (isYes > 1 || isBuy > 1) return null;
  offset += 2;
  return {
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
