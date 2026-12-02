// What the screens need from the signed-in member. Privy provides it in the app (privy.tsx);
// the mock wallet provides it in dev without a Privy app ID and in tests (mock/wallet.tsx).
// Members sign everything themselves: there is no server signer anywhere behind this.
import { createContext, useContext } from "react";
import type { Lifetime } from "./transfer.ts";

export interface Session {
  /** The member's Solana wallet, once they're signed in and it exists. */
  address: string | null;
  /** Opens phone sign-in when needed. Resolves to the wallet address, or null if the member backs out. */
  signIn(): Promise<string | null>;
  accessToken(): Promise<string | null>;
  usdcBalance(): Promise<bigint>;
  latestBlockhash(): Promise<Lifetime>;
  /** The member signs and sends the transaction from their own wallet. */
  signAndSend(transaction: Uint8Array): Promise<void>;
  /** Opens Privy's card and Apple Pay onramp into the member's wallet, as USDC. */
  applePay(amountUsd: string): Promise<void>;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("no session provider");
  return session;
}
