// The real session: Privy phone sign-in, the member's embedded Solana wallet, focal's signer on
// it (useSigners), and Privy's onramp. The browser only authenticates and approves focal's one-time
// wallet policy during /setup; after setup, trades, bill splits, and direct P2P sends all execute
// from that same Privy wallet after the member's confirmation in chat.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PrivyProvider, useDepositFunds, useLogin, usePrivy, useSigners } from "@privy-io/react-auth";
import { useExportWallet, useImportWallet } from "@privy-io/react-auth/solana";
import logo from "../../docs/brand/focal-avatar.svg";
import { bounded } from "./contract.ts";
import { USDC_MINT } from "./money.ts";
import { SessionContext, type Session } from "./session.ts";

const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

export function PrivySession(props: { appId: string; children: ReactNode }) {
  const config = useMemo(
    () => ({
      loginMethods: ["sms" as const],
      appearance: {
        theme: "#111312" as const,
        accentColor: "#CFE3BF" as const,
        logo,
        landingHeader: "sign in with your number",
        walletChainType: "solana-only" as const,
      },
      embeddedWallets: {
        ethereum: { createOnLogin: "off" as const },
        solana: { createOnLogin: "users-without-wallets" as const },
        showWalletUIs: false,
      },
    }),
    [],
  );
  return (
    <PrivyProvider appId={props.appId} config={config}>
      <PrivyBridge>{props.children}</PrivyBridge>
    </PrivyProvider>
  );
}

function PrivyBridge(props: { children: ReactNode }) {
  const { ready, authenticated, user, getAccessToken } = usePrivy();
  const { addSigners, removeSigners } = useSigners();
  const { importWallet } = useImportWallet();
  const { exportWallet } = useExportWallet();
  const { depositFunds } = useDepositFunds();

  const embedded = user?.linkedAccounts.find(
    (a) => a.type === "wallet" && a.walletClientType === "privy" && a.chainType === "solana",
  );
  const address = embedded && "address" in embedded ? embedded.address : null;

  // signIn() waits here until Privy has signed the member in and their wallet exists.
  const waiting = useRef<((address: string | null) => void) | null>(null);
  const loginOpened = useRef(false);
  const [signIns, setSignIns] = useState(0);
  const finish = (result: string | null) => {
    waiting.current?.(result);
    waiting.current = null;
    loginOpened.current = false;
  };
  const { login } = useLogin({ onError: () => finish(null) });

  useEffect(() => {
    if (!waiting.current) return;
    if (address) finish(address);
    else if (ready && !authenticated && !loginOpened.current) {
      loginOpened.current = true;
      login();
    }
  }, [signIns, address, ready, authenticated, login]);

  const latest = useRef({ address, getAccessToken, addSigners, removeSigners, importWallet, exportWallet, depositFunds });
  latest.current = { address, getAccessToken, addSigners, removeSigners, importWallet, exportWallet, depositFunds };

  const session = useMemo<Session>(() => {
    const owner = (override?: string) => {
      const a = override || latest.current.address;
      if (!a) throw new Error("not signed in");
      return a;
    };
    return {
      ready,
      address,
      signIn() {
        const a = latest.current.address;
        if (a) return Promise.resolve(a);
        finish(null);
        return new Promise((resolve) => {
          waiting.current = resolve;
          setSignIns((n) => n + 1); // the effect above opens Privy's login once it's ready
        });
      },
      accessToken: () => latest.current.getAccessToken(),
      async addSigners(signers, targetAddress) {
        // An empty policy list would make focal's signer unlimited.
        if (!bounded(signers)) throw new Error("refusing a signer without a policy");
        await latest.current.addSigners({ address: owner(targetAddress), signers });
      },
      async removeSigners(targetAddress) {
        await latest.current.removeSigners({ address: owner(targetAddress) });
      },
      async importWallet(privateKey) {
        // Never pass additionalSigners here: on-device Privy mode rejects it; focal attaches its
        // policy-bounded signer in the normal approve step right after switching wallets.
        const imported = await latest.current.importWallet({ privateKey });
        return imported.address;
      },
      async exportWallet(targetAddress) {
        // The key loads in Privy's iframe on Privy's domain; this page and focal's server never see it.
        await latest.current.exportWallet({ address: owner(targetAddress) });
      },
      async applePay(amountUsd, targetAddress) {
        await latest.current.depositFunds({
          destination: { asset: USDC_MINT, chain: SOLANA_MAINNET, wallet: owner(targetAddress) },
          fiat: { source: { assets: ["usd"], defaultAsset: "usd" }, environment: "production", defaultAmount: amountUsd },
        });
      },
    };
  }, [ready, address]);

  return <SessionContext.Provider value={session}>{props.children}</SessionContext.Provider>;
}
