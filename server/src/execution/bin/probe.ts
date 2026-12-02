// T2's policy probes: signTransaction requests Privy's policy should refuse, built for the wallet
// kept for probing alone. Each request is its own message (a different amount), so no two are the
// same request to Privy, and each is confirmed on its own with a prompt naming that wallet.
import { AccountRole, address, type Instruction } from "@solana/kit";
import { compile } from "../chain.ts";

export interface PolicyProbe {
  prompt: string;
  transaction: string;
  withCaip2: boolean;
}

export function policyProbes(wallet: string, blockhash: string, lastValidBlockHeight: bigint): PolicyProbe[] {
  return ([[1, false], [2, true]] as const).map(([lamports, withCaip2]) => {
    // A System transfer to itself: the guard would refuse it, so T2 goes straight to Privy.
    const transfer: Instruction = {
      programAddress: address("11111111111111111111111111111111"),
      accounts: [{ address: address(wallet), role: AccountRole.WRITABLE_SIGNER }, { address: address(wallet), role: AccountRole.WRITABLE }],
      data: Uint8Array.from([2, 0, 0, 0, lamports, 0, 0, 0, 0, 0, 0, 0]),
    };
    return {
      prompt: `nothing: a signTransaction of a ${lamports}-lamport System transfer${withCaip2 ? ", with caip2" : ""} from the policy-probe wallet ${wallet}, which Privy's policy should refuse and nobody broadcasts`,
      transaction: compile({ feePayer: wallet, instructions: [transfer], blockhash, lastValidBlockHeight }),
      withCaip2,
    };
  });
}
