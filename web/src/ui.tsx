import { useEffect, useMemo, useRef, type ReactNode } from "react";
import chip from "../../docs/brand/bluff-poker-face.svg";
import { ApiError, createApi, type Api } from "./api.ts";
import { useSession } from "./session.ts";

export function Header() {
  return (
    <header className="header">
      <img src={chip} alt="" width={32} height={32} />
      <span>bluff</span>
    </header>
  );
}

export function useApi(): Api {
  const session = useSession();
  const latest = useRef(session);
  latest.current = session;
  return useMemo(() => createApi(() => latest.current.accessToken()), []);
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
      {props.note && <p className="action-note">{props.note}</p>}
      {props.label && (
        <button className="primary" type="button" disabled={props.busy || props.disabled} aria-busy={props.busy} onClick={props.onPress}>
          {props.label}
        </button>
      )}
      {props.error && (
        <p className="error" role="alert">
          {props.error}
        </p>
      )}
      {props.children}
    </div>
  );
}

export function Toast({ message, onDone }: { message: string | null; onDone: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => done.current(), TOAST_MS);
    return () => clearTimeout(t);
  }, [message]);
  if (!message) return null;
  return (
    <div className="toast" role="status">
      {message}
    </div>
  );
}

export const TOAST_MS = 1600;

/** Short copy for anything that went wrong talking to Bluff. */
export function problem(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 401) return "sign in didn't stick. try again.";
    if (e.status === 404) return "can't find that one.";
    if (e.status === 409) return "that's changed. reload and look again.";
    if (e.status === 501) return "live calls aren't open yet.";
  }
  return "couldn't reach bluff. try again.";
}
