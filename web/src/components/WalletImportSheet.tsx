// Wallet switcher and Privy Solana private-key import sheet for /setup and /access.
// Keys stay strictly in browser memory and are sent directly to Privy's client SDK; focal's server
// only ever sees the resulting public Solana address.
import { useState, type FormEvent } from "react";
import type { ReadyState } from "../contract.ts";
import { normalizeSolanaPrivateKey, shortAddress } from "../lib/solana-key.ts";
import { useSession } from "../session.ts";
import { problem, useApi } from "../ui.tsx";

export function WalletControl({
  state,
  onChange,
}: {
  state: ReadyState;
  onChange: (next: ReadyState) => void;
}) {
  const session = useSession();
  const api = useApi();
  const [importing, setImporting] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wallets = state.wallets ?? (state.walletAddress ? [{ address: state.walletAddress, imported: false }] : []);
  const active = state.walletAddress;

  if (!active && !session.importWallet) return null;

  async function pick(address: string) {
    if (address === active || switching) return;
    setError(null);
    setSwitching(address);
    try {
      const next = await api.selectWallet(address);
      if (next.status === "ready") onChange(next);
    } catch (e) {
      setError(problem(e));
    } finally {
      setSwitching(null);
    }
  }

  return (
    <div className="wallet-control">
      <div className="wallet-bar">
        {active && (
          <span className="wallet-active">
            <span className="wallet-k">Wallet</span>
            <span className="wallet-addr">{shortAddress(active)}</span>
            {wallets.find((w) => w.address === active)?.imported && <span className="wallet-tag">Imported</span>}
          </span>
        )}
        {session.importWallet && (
          <button type="button" className="wallet-action" onClick={() => setImporting(true)}>
            Import wallet
          </button>
        )}
      </div>

      {wallets.length > 1 && (
        <div className="wallet-list" role="group" aria-label="Choose active Solana wallet">
          {wallets.map((w) => {
            const selected = w.address === active;
            return (
              <button
                key={w.address}
                type="button"
                className={`wallet-choice${selected ? " wallet-choice-on" : ""}`}
                aria-pressed={selected}
                disabled={switching !== null}
                onClick={() => void pick(w.address)}
              >
                <span className="wallet-addr">{shortAddress(w.address)}</span>
                <span className="wallet-choice-meta">
                  {switching === w.address ? "Switching…" : w.imported ? "Imported" : "Privy"}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {importing && (
        <ImportWalletSheet
          onClose={() => setImporting(false)}
          onImported={(next) => {
            setImporting(false);
            onChange(next);
          }}
        />
      )}
    </div>
  );
}

function ImportWalletSheet({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (next: ReadyState) => void;
}) {
  const session = useSession();
  const api = useApi();
  const [raw, setRaw] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalized = normalizeSolanaPrivateKey(raw);
  const hasInput = raw.trim().length > 0;

  function close() {
    if (busy) return;
    setRaw("");
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!normalized || !session.importWallet || busy) return;
    setError(null);
    setBusy(true);
    try {
      const address = await session.importWallet(normalized);
      setRaw("");
      const next = await api.selectWallet(address);
      if (next.status !== "ready") throw new Error("not ready");
      onImported(next);
    } catch (e) {
      const message = e instanceof Error && e.message ? e.message : "";
      if (/already|exists/i.test(message)) setError("That wallet is already on your account. Select it from the list.");
      else setError(problem(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sheet-backdrop" onClick={close}>
      <div className="import-sheet" role="dialog" aria-modal="true" aria-labelledby="import-wallet-title" onClick={(e) => e.stopPropagation()}>
        <div className="import-head">
          <h2 id="import-wallet-title">Import Solana wallet</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={close} disabled={busy}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <p className="import-sub">
          Paste a Solana private key (base58 from Phantom or Solflare, or a 64-byte JSON array). It goes directly to Privy’s enclave—focal never sees it.
        </p>
        <form className="import-form" onSubmit={submit}>
          <label className="import-label" htmlFor="solana-private-key">
            Solana private key
          </label>
          <div className="import-input-wrap">
            <input
              id="solana-private-key"
              className="import-input"
              type={show ? "text" : "password"}
              value={raw}
              onChange={(e) => setRaw(e.target.value)}
              placeholder="Base58 key or [12, 34, …]"
              autoFocus
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={busy}
            />
            <button type="button" className="import-toggle" onClick={() => setShow((v) => !v)} disabled={busy}>
              {show ? "Hide" : "Show"}
            </button>
          </div>
          {hasInput && !normalized && (
            <p className="import-hint">Enter a valid base58 Solana private key or 64-byte JSON array.</p>
          )}
          <button className="primary" type="submit" disabled={!normalized || busy} aria-busy={busy}>
            {busy ? "Importing…" : "Import and use wallet"}
          </button>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
