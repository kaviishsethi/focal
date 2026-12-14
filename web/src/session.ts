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
  /** Adds focal's signer to the member's wallet (or a specific embedded/imported wallet address), exactly as given. */
  addSigners(signers: SignerGrant[], address?: string): Promise<void>;
  /** Removes every signer from the member's wallet (or a specific embedded/imported wallet address). */
  removeSigners(address?: string): Promise<void>;
  /** Imports an existing Solana wallet via its base58 private key directly into Privy; returns its address. */
  importWallet?(privateKey: string): Promise<string>;
  /** Opens Privy's own export window showing the wallet's private key; focal never sees it. */
  exportWallet?(address?: string): Promise<void>;
  /** Opens Privy's card and Apple Pay onramp into the member's wallet, as USDC. */
  applePay(amountUsd: string, address?: string): Promise<void>;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("no session provider");
  return session;
}
