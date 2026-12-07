import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useFocalMark } from "./lib/theme.ts";
import { ApiError, createApi, type Api } from "./api.ts";
import type { SetupState } from "./contract.ts";
import { useSession } from "./session.ts";

export function Header() {
  const chip = useFocalMark();
  return (
    <header className="header">
      <img src={chip} alt="" width={32} height={32} />
      <span>focal</span>
    </header>
  );
}

export function useApi(): Api {
  const session = useSession();
  const latest = useRef(session);
  latest.current = session;
  return useMemo(() => createApi(() => latest.current.accessToken()), []);
}

/**
 * The server's setup state for the signed-in member. Loads once the session knows who that is;
 * `set` takes the state a POST returns.
 */
export function useSetupState() {
  const session = useSession();
  const api = useApi();
  const [state, set] = useState<SetupState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(() => {
    setFailed(null);
    api.state().then(set, (e: unknown) => {
      // Signed out: the page shows sign-in. The server can still say it isn't ready.
      if (e instanceof ApiError && e.status === 401 && !session.address) set(null);
      else setFailed(problem(e));
    });
  }, [api, session.address]);
  useEffect(() => {
    if (session.ready) load();
  }, [session.ready, load]);
  return { state, set, failed, reload: load };
}

/** The one full-width primary button, pinned to the bottom, with any error as short text under it. */
export function ActionBar(props: {
  label?: string;
  busy?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  error: string | null;
  note?: string;
  children?: ReactNode;
}) {
  return (
    <div className="action-bar">
      {props.label && (
        <button className="primary" type="button" disabled={props.busy || props.disabled} aria-busy={props.busy} onClick={props.onPress}>
          {props.label}
        </button>
      )}
      {props.note && <p className="action-note">{props.note}</p>}
      {props.error && (
        <p className="error" role="alert">
          {props.error}
        </p>
      )}
      {props.children}
    </div>
  );
}

/** The sign-in step both pages start from. */
export function SignIn({ title }: { title: string }) {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function signIn() {
    setError(null);
    setBusy(true);
    try {
      if (!(await session.signIn())) setError("Sign in didn’t finish. Try again.");
    } catch {
      setError("Sign in didn’t finish. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Hero title={title} sub="Sign in with the number you text focal from.">
      <ActionBar label="Sign in with your number" busy={busy} onPress={signIn} error={error} />
    </Hero>
  );
}

/** focal's chip, a big headline and a one-line subhead, centered, with the page's content under it. */
export function Hero(props: { title: string; sub?: string; children?: ReactNode }) {
  const chip = useFocalMark();
  return (
    <main className="page hero">
      <img className="hero-chip" src={chip} alt="" width={88} height={88} />
      <h1 className="hero-title">{props.title}</h1>
      {props.sub && <p className="hero-sub">{props.sub}</p>}
      {props.children}
    </main>
  );
}

/** Short copy for anything that went wrong talking to focal. */
export function problem(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 401) return "Sign in didn’t stick. Try again.";
    if (e.status === 403) return "focal needs the number you text it from. Sign in with that one.";
    if (e.status === 409) return "That didn’t take. Try again.";
  }
  return "Couldn’t reach focal. Try again.";
}
