// "connect wallet" as one text button: connects the only Solana wallet in the browser, lists them when there are
// several, and says where to get one when there's none. Read-only: the address feeds balance reads and the guard
// preview, never a signature. The connected state is the page's to show.
import { WALLET_INSTALL, type WalletState } from "../lib/solana-wallet.ts";
import "./brand.css";

export function WalletConnect({ wallet, label = "connect wallet" }: { wallet: WalletState; label?: string }) {
  if (wallet.address) return null;
  return (
    <span className="wc">
      {wallet.choices ? (
        <span className="wc-choices" role="group" aria-label="choose a wallet">
          <span>connect</span>
          {wallet.choices.map((w) => (
            <button key={w.id} type="button" className="b-link wc-btn" onClick={() => void wallet.connect(w)}>
              {w.name}
            </button>
          ))}
        </span>
      ) : (
        <button type="button" className="b-link wc-btn" disabled={wallet.busy} aria-busy={wallet.busy} onClick={() => void wallet.connect()}>
          {wallet.busy ? "connecting" : label}
        </button>
      )}
      {wallet.problem === "none" ? (
        <span className="wc-note" role="status">
          no solana wallet in this browser. get{" "}
          {WALLET_INSTALL.map((w, i) => (
            <span key={w.name}>
              {i > 0 && " or "}
              <a className="b-link" href={w.href} target="_blank" rel="noreferrer">
                {w.name}
              </a>
            </span>
          ))}
          , or keep going in the demo.
        </span>
      ) : (
        wallet.problem && (
          <span className="wc-note wc-error" role="alert">
            {wallet.problem}
          </span>
        )
      )}
    </span>
  );
}
