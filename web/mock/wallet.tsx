// A stand-in for Privy and the Solana RPC: sign-in succeeds at once, the balance is a number in
// memory and nothing is broadcast. Used by tests, and by `npm run dev` when no Privy app ID is set.
import { useMemo, useRef, useState, type ReactNode } from "react";
import { blockhash } from "@solana/kit";
import { toBaseUnits, USDC_DECIMALS } from "../src/money.ts";
import { SessionContext, type Session } from "../src/session.ts";
import { ADDRESSES, MOCK_BALANCE_USD } from "./fixtures.ts";

export function MockWalletProvider(props: {
  children: ReactNode;
  signedIn?: boolean;
  balanceUsd?: string;
  /** Return false to act as a member backing out of sign-in. */
  onSignIn?: () => boolean;
  onSend?: (transaction: Uint8Array) => void;
  onApplePay?: (amountUsd: string) => void;
}) {
  const [address, setAddress] = useState<string | null>(props.signedIn ? ADDRESSES.member : null);
  const signedIn = useRef(address !== null);
  const balance = useRef(toBaseUnits(props.balanceUsd ?? MOCK_BALANCE_USD, USDC_DECIMALS));
  const handlers = useRef(props);
  handlers.current = props;

  const session = useMemo<Session>(
    () => ({
      address,
      async signIn() {
        if (!signedIn.current && handlers.current.onSignIn?.() === false) return null;
        signedIn.current = true;
        setAddress(ADDRESSES.member);
        return ADDRESSES.member;
      },
      accessToken: async () => (signedIn.current ? "mock-access-token" : null),
      usdcBalance: async () => balance.current,
      latestBlockhash: async () => ({ blockhash: blockhash("EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k"), lastValidBlockHeight: 1n }),
      async signAndSend(transaction) {
        handlers.current.onSend?.(transaction);
      },
      async applePay(amountUsd) {
        handlers.current.onApplePay?.(amountUsd);
        balance.current += toBaseUnits(amountUsd, USDC_DECIMALS);
      },
    }),
    [address],
  );
  return <SessionContext.Provider value={session}>{props.children}</SessionContext.Provider>;
}
