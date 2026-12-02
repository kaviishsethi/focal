import { describe, expect, it } from "vitest";
import {
  AccountRole,
  address,
  blockhash,
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import { getTransferCheckedInstructionDataDecoder, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import type { SplitPay } from "../src/contract.ts";
import { baseUnitsToCentsUp, formatUsd, toBaseUnits } from "../src/money.ts";
import { buildSplitTransfer, USDC_MINT, usdcAccount } from "../src/transfer.ts";
import { ADDRESSES } from "../mock/fixtures.ts";

const lifetime = { blockhash: blockhash("EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k"), lastValidBlockHeight: 100n };
const pay = (amountUsd: string, overrides: Partial<SplitPay> = {}): SplitPay => ({
  recipient: ADDRESSES.sam,
  amountUsd,
  reference: ADDRESSES.thaiReference,
  usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  ...overrides,
});

async function decode(amountUsd: string) {
  const bytes = await buildSplitTransfer({ owner: ADDRESSES.member, pay: pay(amountUsd), shareUsd: amountUsd, lifetime });
  const tx = getTransactionDecoder().decode(bytes);
  const message = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(tx.messageBytes));
  expect(message.instructions).toHaveLength(1);
  const ix = message.instructions[0]!;
  return { tx, message, ix, data: getTransferCheckedInstructionDataDecoder().decode(ix.data!) };
}

describe("split transfer builder", () => {
  it("uses mainnet USDC", () => {
    expect(USDC_MINT).toBe("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
  });

  it.each([
    ["46.00", 46_000_000n],
    ["19.33", 19_330_000n],
    ["0.01", 10_000n],
    ["1234.5", 1_234_500_000n],
  ])("sends exactly %s USDC as %s base units with 6 decimals", async (usd, units) => {
    const { data } = await decode(usd);
    expect(data.amount).toBe(units);
    expect(data.decimals).toBe(6);
  });

  it("is a transferChecked from the member's USDC account to the recipient's, with the right mint", async () => {
    const { ix, message } = await decode("46.00");
    expect(ix.programAddress).toBe(TOKEN_PROGRAM_ADDRESS);
    const [source, mint, destination, authority] = ix.accounts!;
    expect(source?.address).toBe(await usdcAccount(address(ADDRESSES.member)));
    expect(mint?.address).toBe(USDC_MINT);
    expect(destination?.address).toBe(await usdcAccount(address(ADDRESSES.sam)));
    // The member is also the fee payer, so the compiled message marks them a writable signer.
    expect(authority).toMatchObject({ address: ADDRESSES.member, role: AccountRole.WRITABLE_SIGNER });
    expect(message.feePayer.address).toBe(ADDRESSES.member);
  });

  it("includes the reference key as a read-only, non-signer account", async () => {
    const { ix, tx } = await decode("46.00");
    expect(ix.accounts!.at(-1)).toEqual({ address: ADDRESSES.thaiReference, role: AccountRole.READONLY });
    // Only the member signs.
    expect(Object.keys(tx.signatures)).toEqual([ADDRESSES.member]);
  });

  it("rejects an amount that doesn't match the share", async () => {
    await expect(
      buildSplitTransfer({ owner: ADDRESSES.member, pay: pay("46.01"), shareUsd: "46.00", lifetime }),
    ).rejects.toThrow("amount doesn't match the share");
  });

  it("rejects another mint, a zero amount and sub-micro amounts", async () => {
    const build = (p: SplitPay, shareUsd = p.amountUsd) => buildSplitTransfer({ owner: ADDRESSES.member, pay: p, shareUsd, lifetime });
    await expect(build(pay("46.00", { usdcMint: TOKEN_PROGRAM_ADDRESS }))).rejects.toThrow("not the usdc mint");
    await expect(build(pay("0.00"))).rejects.toThrow("nothing to pay");
    await expect(build(pay("1.0000001"))).rejects.toThrow("more than 6 decimals");
    await expect(build(pay("-5"))).rejects.toThrow("not a decimal amount");
  });
});

describe("money", () => {
  it("formats decimal strings without floats", () => {
    expect(formatUsd("184.00")).toBe("$184");
    expect(formatUsd("52.3")).toBe("$52.30");
    expect(formatUsd("4.92")).toBe("$4.92");
    expect(formatUsd("1234.50")).toBe("$1,234.50");
    expect(formatUsd("0.10")).toBe("$0.10");
  });

  it("rounds a shortfall up to the cent", () => {
    expect(baseUnitsToCentsUp(26_000_000n, 6)).toBe("26");
    expect(baseUnitsToCentsUp(5_080_000n, 6)).toBe("5.08");
    expect(baseUnitsToCentsUp(5_080_001n, 6)).toBe("5.09");
    expect(toBaseUnits("21.5", 6)).toBe(21_500_000n);
  });
});
