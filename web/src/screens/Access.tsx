// /access: whether focal can sign, removing it, and exporting the wallet's key to take it elsewhere.
// One switch row, "focal can sign", follows The Athletic's "App Settings" (Appllama oth_hj0zb): a bold label, one line
// saying what the state means, the switch on the right. Pausing and resuming are the switch. Removing asks first in an
// iOS-style action sheet, then calls Privy's removeSigners, then has the server check that focal's signer is gone.
import { useState } from "react";
import { WalletControl } from "../components/WalletImportSheet.tsx";
import type { ReadyState, SetupState } from "../contract.ts";
import { useSession } from "../session.ts";
import { ActionBar, Hero, problem, SignIn, useApi, useSetupState } from "../ui.tsx";

export function Access() {
  const session = useSession();
  const { state, set, failed, reload } = useSetupState();

  if (state?.status === "not_ready") return <Hero title="focal isn’t set up yet" sub="Try again in a bit." />;
  if (session.ready && !session.address) return <SignIn title="Access" />;
  if (failed) {
    return (
      <Hero title="Couldn’t load focal’s access">
        <ActionBar label="Try again" onPress={reload} error={failed} />
      </Hero>
    );
  }
  if (!state) return <main className="page" aria-busy="true" />;
  return <AccessCard state={state} onChange={set} />;
}

function AccessCard({ state, onChange }: { state: ReadyState; onChange: (state: ReadyState) => void }) {
  const session = useSession();
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = state.signer === "active";

  async function run(work: () => Promise<SetupState>) {
    setError(null);
    setBusy(true);
    try {
      const next = await work();
      if (next.status === "ready") onChange(next);
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  }

  const remove = () => {
    setConfirming(false);
    return run(async () => {
      await session.removeSigners(state.walletAddress ?? undefined);
      return api.revoked();
    });
  };

  const live = on && !state.paused;
  const line = !on ? "Off. focal isn’t connected to your wallet." : state.paused ? "Paused. Nothing moves until you turn it back on." : "Acting on your confirmed calls.";

  return (
    <main className="page settings">
      <h1 className="settings-title">Access</h1>
      <div className="card">
        <div className="switch-row">
          <span className="switch-what">
            <span className="switch-label" id="access-sign">
              focal can sign
            </span>
            <span className="switch-state">{line}</span>
          </span>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={live}
            aria-labelledby="access-sign"
            disabled={!on}
            aria-busy={busy}
            onClick={() => {
              if (!busy) void run(state.paused ? api.resume : api.pause);
            }}
          >
            <span className="switch-knob" />
          </button>
        </div>
      </div>
      <p className="card-note">It only spends what you confirm.</p>

      <WalletControl state={state} onChange={onChange} />

      {session.exportWallet && state.walletAddress && (
        <>
          <div className="card">
            <button
              type="button"
              className="card-row"
              disabled={busy}
              onClick={() => {
                setError(null);
                session.exportWallet!(state.walletAddress ?? undefined).catch((e) => setError(problem(e)));
              }}
            >
              Export private key
            </button>
          </div>
          <p className="card-note">Opens in Privy. Import it into Phantom or Solflare to send funds anywhere.</p>
        </>
      )}

      {state.signer === "none" ? (
        <a className="text-link" href="/setup">
          Set up focal
        </a>
      ) : (
        <div className="card">
          <button type="button" className="card-row destructive" disabled={busy} onClick={() => setConfirming(true)}>
            Remove focal
          </button>
        </div>
      )}
      {state.signer === "mismatch" && (
        <a className="text-link" href="/setup">
          Set focal up again
        </a>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {confirming && (
        <div className="sheet-backdrop" onClick={() => setConfirming(false)}>
          <div className="action-sheet" role="alertdialog" aria-label="Remove focal?" onClick={(e) => e.stopPropagation()}>
            <div className="action-group">
              <p className="action-message">
                <strong>Remove focal?</strong>
                You’ll need the setup link again before you can call.
              </p>
              <button type="button" className="action-button destructive" onClick={remove}>
                Remove focal
              </button>
            </div>
            <button type="button" className="action-button action-cancel" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
