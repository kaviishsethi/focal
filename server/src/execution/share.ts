// A split share, paid from the member's wallet to the split payer's (design §D): a legacy
// transaction with no lookup table, sponsored. It creates the payer's USDC account if it's missing,
// then moves exactly the share with TransferChecked, carrying the Solana Pay reference as a
// read-only account so the payment can be found by it later.
import { AccountRole, address, type Instruction } from "@solana/kit";
import { ASSOCIATED_TOKEN_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from "../wallets/policy.ts";
import { associatedTokenAccount } from "../wallets/sign.ts";
import { compile, computeBudget } from "./chain.ts";
import type { Chain } from "./chain.ts";
import { executionConfig } from "./config.ts";

const SYSTEM_PROGRAM = "11111111111111111111111111111111";

export async function buildShare(options: {
  chain: Chain;
  member: string;
  recipient: string;
  amountMicros: bigint;
  reference: string;
}): Promise<{ transaction: string; destination: string; lastValidBlockHeight: bigint }> {
  const { chain, member, recipient, amountMicros, reference } = options;
  if (amountMicros <= 0n) throw new RangeError("A share needs a positive amount");
  const [source, destination] = await Promise.all([associatedTokenAccount(member, USDC_MINT), associatedTokenAccount(recipient, USDC_MINT)]);
  const createDestination: Instruction = {
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM),
    accounts: [
      { address: address(member), role: AccountRole.WRITABLE_SIGNER },
      { address: address(destination), role: AccountRole.WRITABLE },
      { address: address(recipient), role: AccountRole.READONLY },
      { address: address(USDC_MINT), role: AccountRole.READONLY },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
      { address: address(TOKEN_PROGRAM), role: AccountRole.READONLY },
    ],
    data: new Uint8Array([1]),
  };
  const data = new Uint8Array(10);
  data[0] = 12;
  new DataView(data.buffer).setBigUint64(1, amountMicros, true);
  data[9] = 6;
  const transfer: Instruction = {
    programAddress: address(TOKEN_PROGRAM),
    accounts: [
      { address: address(source), role: AccountRole.WRITABLE },
      { address: address(USDC_MINT), role: AccountRole.READONLY },
      { address: address(destination), role: AccountRole.WRITABLE },
      { address: address(member), role: AccountRole.READONLY_SIGNER },
      { address: address(reference), role: AccountRole.READONLY },
    ],
    data,
  };
  const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
  const { computeUnits, computeUnitPriceMicroLamports } = executionConfig.share;
  const transaction = compile({
    feePayer: member,
    instructions: [...computeBudget(computeUnits, computeUnitPriceMicroLamports), createDestination, transfer],
    blockhash,
    lastValidBlockHeight,
    legacy: true,
  });
  return { transaction, destination, lastValidBlockHeight };
}
