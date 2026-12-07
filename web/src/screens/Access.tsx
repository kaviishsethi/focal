// /access: pause, resume or remove focal. Nothing else.
// The card follows Claude's "Permissions" (Appllama oth_vd3d4): a rounded card of rows with
// right-aligned values. The pill and footer note follow Layla's "Connected apps" (oth_4m64e).
// Removing asks first in an iOS-style action sheet, then calls Privy's removeSigners, then has the
// server check that focal's signer is gone.
import { useState } from "react";
import type { ReadyState, SetupState } from "../contract.ts";
import { useSession } from "../session.ts";
import { ActionBar, Hero, problem, SignIn, useApi, useSetupState } from "../ui.tsx";

export function Access() {
  const session = useSession();
  const { state, set, failed, reload } = useSetupState();

  if (state?.status === "not_ready") return <Hero title="focal isn't set up yet" sub="try again in a bit." />;
  if (session.ready && !session.address) return <SignIn title="focal's access" />;
  if (failed) {
    return (
      <Hero title="couldn't load focal's access">
        <ActionBar label="try again" onPress={reload} error={failed} />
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
      await session.removeSigners();
      return api.revoked();
    });
  };

  return (
    <main className="page">
      <h1 className="page-title">access</h1>
      <div className="card" role="group" aria-label="focal">
        <div className="card-row">
          <span className="card-label">focal</span>
          <span className="card-value">{on ? (state.paused ? "paused" : "on") : "off"}</span>
          {on && (
            <button type="button" className="pill" disabled={busy} onClick={() => run(state.paused ? api.resume : api.pause)}>
              {state.paused ? "resume" : "pause"}
            </button>
          )}
        </div>
      </div>
      <p className="card-note">focal acts on your confirmed calls, fades, and folds. it never spends past the amount you confirm.</p>

      {state.signer === "none" ? (
        <a className="text-link" href="/setup">
          set up focal
        </a>
      ) : (
        <div className="card">
          <button type="button" className="card-row destructive" disabled={busy} onClick={() => setConfirming(true)}>
            remove focal
          </button>
        </div>
      )}
      {state.signer === "mismatch" && (
        <a className="text-link" href="/setup">
          set focal up again
        </a>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {confirming && (
        <div className="sheet-backdrop" onClick={() => setConfirming(false)}>
          <div className="action-sheet" role="alertdialog" aria-label="remove focal?" onClick={(e) => e.stopPropagation()}>
            <div className="action-group">
              <p className="action-message">
                <strong>remove focal?</strong>
                you'll need the setup link again before you can call.
              </p>
              <button type="button" className="action-button destructive" onClick={remove}>
                remove focal
              </button>
            </div>
            <button type="button" className="action-button action-cancel" onClick={() => setConfirming(false)}>
              cancel
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
