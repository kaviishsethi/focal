// Builds the member's USDC payment for a split, in the browser, per the Solana Pay transfer spec:
// an SPL Token transferChecked from the member's associated token account to the recipient's,
// with the split's reference key appended as a read-only account so the server can find it.
import {
  AccountRole,
  address,
  appendTransactionMessageInstruction,
  compileTransaction,
  createTransactionMessage,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
} from "@solana/kit";
import { findAssociatedTokenPda, getTransferCheckedInstruction, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import type { SplitPay } from "./contract.ts";
import { toBaseUnits, USDC_DECIMALS } from "./money.ts";

export const USDC_MINT = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

export interface Lifetime {
  blockhash: Blockhash;
  lastValidBlockHeight: bigint;
}

export async function usdcAccount(owner: Address): Promise<Address> {
  const [ata] = await findAssociatedTokenPda({ owner, mint: USDC_MINT, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  return ata;
}

/**
 * The unsigned transaction bytes for the member to sign. `shareUsd` is the member's share as the
 * split page shows it; the transfer must match it exactly, and the mint must be mainnet USDC.
 */
export async function buildSplitTransfer(input: {
  owner: string;
  pay: SplitPay;
  shareUsd: string;
  lifetime: Lifetime;
}): Promise<Uint8Array> {
  const { pay, lifetime } = input;
  if (pay.usdcMint !== USDC_MINT) throw new Error("not the usdc mint");
  const amount = toBaseUnits(pay.amountUsd, USDC_DECIMALS);
  if (amount <= 0n) throw new Error("nothing to pay");
  if (amount !== toBaseUnits(input.shareUsd, USDC_DECIMALS)) throw new Error("amount doesn't match the share");

  const owner = address(input.owner);
  const reference = address(pay.reference);
  const [source, destination] = await Promise.all([usdcAccount(owner), usdcAccount(address(pay.recipient))]);

  const transfer = getTransferCheckedInstruction({
    source,
    mint: USDC_MINT,
    destination,
    authority: owner,
    amount,
    decimals: USDC_DECIMALS,
  });
  const withReference = {
    ...transfer,
    accounts: [...transfer.accounts, { address: reference, role: AccountRole.READONLY }],
  };

  const tx = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(owner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstruction(withReference, m),
    (m) => compileTransaction(m),
  );
  return new Uint8Array(getTransactionEncoder().encode(tx));
}
