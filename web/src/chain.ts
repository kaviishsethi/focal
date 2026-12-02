// The two chain reads the app needs: the member's USDC balance and a recent blockhash.
import { address, createSolanaRpc } from "@solana/kit";
import { fetchMaybeToken } from "@solana-program/token";
import { usdcAccount, type Lifetime } from "./transfer.ts";

export interface Chain {
  usdcBalance(owner: string): Promise<bigint>;
  latestBlockhash(): Promise<Lifetime>;
}

export function rpcChain(rpcUrl: string): Chain {
  const rpc = createSolanaRpc(rpcUrl);
  return {
    async usdcBalance(owner) {
      const account = await fetchMaybeToken(rpc, await usdcAccount(address(owner)));
      return account.exists ? account.data.amount : 0n;
    },
    async latestBlockhash() {
      const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      return value;
    },
  };
}
