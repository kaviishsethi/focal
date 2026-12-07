// What the pages need from the signed-in member. Privy provides it in the app (privy.tsx); the
// mock wallet provides it in dev without a Privy app ID and in tests (mock/wallet.tsx).
import { createContext, useContext } from "react";
import type { SignerGrant } from "./contract.ts";

export interface Session {
  /** False until Privy knows whether the member is signed in. */
  ready: boolean;
  /** The member's embedded Solana wallet, once they're signed in and it exists. */
  address: string | null;
  /** Opens phone sign-in when needed. Resolves to the wallet address, or null if the member backs out. */
  signIn(): Promise<string | null>;
  accessToken(): Promise<string | null>;
  /** Adds focal's signer to the member's wallet, exactly as given. */
  addSigners(signers: SignerGrant[]): Promise<void>;
  /** Removes every signer from the member's wallet. */
  removeSigners(): Promise<void>;
  /** Opens Privy's card and Apple Pay onramp into the member's wallet, as USDC. */
  applePay(amountUsd: string): Promise<void>;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("no session provider");
  return session;
}
