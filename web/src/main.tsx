import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import chip from "../../docs/brand/bluff-poker-face.svg";
import { App } from "./App.tsx";
import "./styles.css";

const icon = document.createElement("link");
icon.rel = "icon";
icon.href = chip;
document.head.append(icon);

async function withSession(app: ReactNode): Promise<ReactNode> {
  const appId = import.meta.env.VITE_PRIVY_APP_ID;
  const rpcUrl = import.meta.env.VITE_SOLANA_RPC_URL;
  if (appId && rpcUrl) {
    const { PrivySession } = await import("./privy.tsx");
    return (
      <PrivySession appId={appId} rpcUrl={rpcUrl}>
        {app}
      </PrivySession>
    );
  }
  if (import.meta.env.DEV) {
    const { MockWalletProvider } = await import("../mock/wallet.tsx");
    return <MockWalletProvider>{app}</MockWalletProvider>;
  }
  return <p className="page-note">bluff isn't set up here.</p>;
}

createRoot(document.getElementById("root")!).render(<StrictMode>{await withSession(<App />)}</StrictMode>);
