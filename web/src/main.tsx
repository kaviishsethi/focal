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
  if (appId) {
    const { PrivySession } = await import("./privy.tsx");
    return <PrivySession appId={appId}>{app}</PrivySession>;
  }
  if (import.meta.env.DEV) {
    // No Privy app ID in dev: the mock backend, with a preset from ?mock= (see mock/fixtures.ts).
    const [{ createMockBackend }, { MockWalletProvider }, { PRESETS }] = await Promise.all([
      import("../mock/api.ts"),
      import("../mock/wallet.tsx"),
      import("../mock/fixtures.ts"),
    ]);
    const name = new URLSearchParams(window.location.search).get("mock") ?? "new";
    const backend = createMockBackend(name in PRESETS ? (name as keyof typeof PRESETS) : "new");
    window.fetch = backend.fetch();
    return <MockWalletProvider backend={backend}>{app}</MockWalletProvider>;
  }
  return <p className="page-note">bluff isn't set up here.</p>;
}

createRoot(document.getElementById("root")!).render(<StrictMode>{await withSession(<App />)}</StrictMode>);
