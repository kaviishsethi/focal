// The real session: Privy phone sign-in, the member's embedded Solana wallet, and Privy's onramp.
// The member's wallet signs every transaction on their device. No session signers, no delegated
// actions, no server keys.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PrivyProvider, useDepositFunds, useLogin, usePrivy } from "@privy-io/react-auth";
import { useSignAndSendTransaction, useWallets } from "@privy-io/react-auth/solana";
import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit";
import chip from "../../docs/brand/bluff-poker-face.svg";
import { rpcChain } from "./chain.ts";
import { SessionContext, type Session } from "./session.ts";
import { USDC_MINT } from "./transfer.ts";

const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

export function PrivySession(props: { appId: string; rpcUrl: string; children: ReactNode }) {
  const config = useMemo(
    () => ({
      loginMethods: ["sms" as const],
      appearance: {
        theme: "#F4EBD9" as const,
        accentColor: "#D7263D" as const,
        logo: chip,
        landingHeader: "sign in with your number",
        walletChainType: "solana-only" as const,
      },
      embeddedWallets: {
        ethereum: { createOnLogin: "off" as const },
        solana: { createOnLogin: "users-without-wallets" as const },
        showWalletUIs: false,
      },
      solana: {
        rpcs: {
          "solana:mainnet": {
            rpc: createSolanaRpc(props.rpcUrl),
            rpcSubscriptions: createSolanaRpcSubscriptions(props.rpcUrl.replace(/^http/, "ws")),
          },
        },
      },
    }),
    [props.rpcUrl],
  );
  return (
    <PrivyProvider appId={props.appId} config={config}>
      <PrivyBridge rpcUrl={props.rpcUrl}>{props.children}</PrivyBridge>
    </PrivyProvider>
  );
}

function PrivyBridge(props: { rpcUrl: string; children: ReactNode }) {
  const { ready, authenticated, user, getAccessToken } = usePrivy();
  const { wallets } = useWallets();
  const { signAndSendTransaction } = useSignAndSendTransaction();
  const { depositFunds } = useDepositFunds();
  const chain = useMemo(() => rpcChain(props.rpcUrl), [props.rpcUrl]);

  const embedded = user?.linkedAccounts.find(
    (a) => a.type === "wallet" && a.walletClientType === "privy" && a.chainType === "solana",
  );
  const wallet = wallets.find((w) => embedded && "address" in embedded && w.address === embedded.address) ?? null;

  // signIn() waits here until Privy has signed the member in and their wallet exists.
  const waiting = useRef<((address: string | null) => void) | null>(null);
  const loginOpened = useRef(false);
  const [signIns, setSignIns] = useState(0);
  const finish = (address: string | null) => {
    waiting.current?.(address);
    waiting.current = null;
    loginOpened.current = false;
  };
  const { login } = useLogin({ onError: () => finish(null) });

  useEffect(() => {
    if (!waiting.current) return;
    if (wallet) finish(wallet.address);
    else if (ready && !authenticated && !loginOpened.current) {
      loginOpened.current = true;
      login();
    }
  }, [signIns, wallet, ready, authenticated, login]);

  const latest = useRef({ wallet, getAccessToken, signAndSendTransaction, depositFunds });
  latest.current = { wallet, getAccessToken, signAndSendTransaction, depositFunds };

  const session = useMemo<Session>(() => {
    const owner = () => {
      const w = latest.current.wallet;
      if (!w) throw new Error("not signed in");
      return w;
    };
    return {
      address: wallet?.address ?? null,
      signIn() {
        const w = latest.current.wallet;
        if (w) return Promise.resolve(w.address);
        finish(null);
        return new Promise((resolve) => {
          waiting.current = resolve;
          setSignIns((n) => n + 1); // the effect above opens Privy's login once it's ready
        });
      },
      accessToken: () => latest.current.getAccessToken(),
      usdcBalance: () => chain.usdcBalance(owner().address),
      latestBlockhash: () => chain.latestBlockhash(),
      async signAndSend(transaction) {
        await latest.current.signAndSendTransaction({ transaction, wallet: owner(), chain: "solana:mainnet" });
      },
      async applePay(amountUsd) {
        await latest.current.depositFunds({
          destination: { asset: USDC_MINT, chain: SOLANA_MAINNET, wallet: owner().address },
          fiat: { source: { assets: ["usd"], defaultAsset: "usd" }, environment: "production", defaultAmount: amountUsd },
        });
      },
    };
  }, [wallet?.address, chain]);

  return <SessionContext.Provider value={session}>{props.children}</SessionContext.Provider>;
}
