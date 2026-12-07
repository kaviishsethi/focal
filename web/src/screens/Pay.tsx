// /pay/:id: read-only payment receipt & on-chain status view.
// Payments are confirmed and executed directly in chat through the member's same focal Privy wallet,
// so this screen never prompts for browser signing — it shows payer, payee, amount, purpose, live
// chain status, and the Solscan link to its two participants only (anyone else gets a 403).
import { useEffect, useState, type ReactNode } from "react";
import { useFocalMark } from "../lib/theme.ts";
import { ApiError } from "../api.ts";
import { fetchPayment, verifyPayment, type PaymentView } from "../public-api.ts";
import { useSession } from "../session.ts";
import { ActionBar, Hero } from "../ui.tsx";

type Load = { status: "loading" } | { status: "failed"; error: unknown } | { status: "ready"; payment: PaymentView };

export function Pay({ id }: { id: string }) {
  const chip = useFocalMark();
  const session = useSession();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [loads, setLoads] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const signedIn = session.address !== null;

  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    setLoad({ status: "loading" });
    void (async () => {
      try {
        const payment = await fetchPayment(id, await token(session));
        if (live) setLoad({ status: "ready", payment });
      } catch (e) {
        if (live) setLoad({ status: "failed", error: e });
      }
    })();
    return () => {
      live = false;
    };
    // The session object changes with the address; signing in is the only change that should reload.
  }, [id, signedIn, loads]);

  if (!session.ready) return <main className="page" aria-busy="true" />;
  if (!signedIn) return <SignInToView />;
  if (load.status === "loading") return <main className="page" aria-busy="true" />;
  if (load.status === "failed") return <LoadFailed error={load.error} retry={() => setLoads((n) => n + 1)} />;

  const payment = load.payment;
  const update = (patch: Partial<PaymentView>) => setLoad({ status: "ready", payment: { ...payment, ...patch } });
  const expired = payment.status === "expired" || (isOpen(payment.status) && payment.expiresAt <= Date.now());
  const effectiveStatus = expired ? "expired" : payment.status;
  const purpose = payment.purpose === "send" ? "send" : "tab";
  const amountText = payment.rail === "usdc" ? `${payment.amountLabel} usdc` : payment.amountLabel;

  async function refreshStatus() {
    setChecking(true);
    setError(null);
    try {
      const verified = await verifyPayment(id, await token(session));
      update({
        status: verified.status,
        signature: verified.signature ?? payment.signature,
        explorerUrl: verified.explorerUrl ?? payment.explorerUrl,
      });
    } catch (e) {
      setError(paymentProblem(e));
    } finally {
      setChecking(false);
    }
  }

  return (
    <main className="page hero">
      <img className="hero-chip" src={chip} alt="" width={64} height={64} />
      <h1 className="hero-title">{headline(payment, purpose)}</h1>
      <p className="hero-sub mono">{amountText}</p>

      <div className="card" style={{ width: "100%" }}>
        <Row label="from" value={payment.from} />
        <Row label="to" value={payment.to} />
        <Row label="amount" value={<span className="mono">{amountText}</span>} />
        <Row label="purpose" value={purpose === "send" ? "direct send" : "tab settlement"} />
        {payment.note && <Row label="note" value={payment.note} />}
        <Row label="status" value={<StatusPill status={effectiveStatus} />} />
        {payment.signature && <Row label="tx" value={<span className="mono">{short(payment.signature)}</span>} />}
      </div>

      <p className="fineprint">{footerNote(payment, effectiveStatus)}</p>

      <Outcome payment={payment} expired={expired} checking={checking} onRefresh={() => void refreshStatus()} />

      {error && <ActionBar error={error} />}
    </main>
  );
}

function footerNote(payment: PaymentView, status: string): string {
  if (status === "expired" || status === "failed") return "no money moved.";
  if (status === "settled") return `paid from ${payment.from}'s focal wallet — confirmed in chat.`;
  if (status === "submitted") return `sent from ${payment.from}'s focal wallet — waiting on solana to finalize.`;
  return payment.role === "payer"
    ? "confirm with 👍 in chat to send from your focal wallet."
    : `waiting on ${payment.from} to confirm in chat.`;
}

function headline(payment: PaymentView, purpose: "tab" | "send"): string {
  const payer = payment.role === "payer";
  if (payment.status === "settled") {
    if (purpose === "send") return payer ? `sent to ${payment.to}` : `${payment.from} sent you`;
    return payer ? `paid ${payment.to}` : `${payment.from} paid you`;
  }
  if (purpose === "send") return payer ? `send to ${payment.to}` : `${payment.from} sends you`;
  return payer ? `pay ${payment.to}` : `${payment.from} pays you`;
}

function SignInToView() {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function signIn() {
    setError(null);
    setBusy(true);
    try {
      if (!(await session.signIn())) setError("sign in didn't finish. try again.");
    } catch {
      setError("sign in didn't finish. try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Hero title="a payment receipt" sub="sign in with the number you text focal from.">
      <ActionBar label="sign in to view receipt" busy={busy} onPress={() => void signIn()} error={error} />
    </Hero>
  );
}

function LoadFailed({ error, retry }: { error: unknown; retry: () => void }) {
  const status = error instanceof ApiError ? error.status : null;
  if (status === 403) {
    return <Hero title="this payment isn't yours" sub="only the two people on it can open it. sign in with the number you text focal from." />;
  }
  if (status === 404) return <Hero title="no payment here" sub="check the link focal sent in the chat." />;
  if (status === 410) return <Hero title="that link's expired" sub="ask focal for a new one in the chat." />;
  return (
    <Hero title="couldn't load this payment">
      <ActionBar label="try again" onPress={retry} error={status === 401 ? "sign in didn't stick. try again." : "couldn't reach focal. try again."} />
    </Hero>
  );
}

function Outcome(props: { payment: PaymentView; expired: boolean; checking: boolean; onRefresh: () => void }) {
  const { payment } = props;
  const link = payment.explorerUrl && (
    <a className="hero-link" href={payment.explorerUrl} target="_blank" rel="noreferrer">
      view on solscan ↗
    </a>
  );
  if (payment.status === "settled" || payment.status === "submitted") {
    return (
      <>
        <p className="hero-sub">
          {payment.status === "settled" ? "paid on chain." : "submitted. waiting on the chain."}
        </p>
        {link}
        <button type="button" className="text-link" disabled={props.checking} onClick={props.onRefresh}>
          {props.checking ? "refreshing…" : "refresh status"}
        </button>
      </>
    );
  }
  if (props.expired) return <p className="hero-sub">this payment expired. ask focal for a new one in the chat.</p>;
  if (payment.status === "failed") return <p className="hero-sub">that payment didn't go through. ask focal for a new one in the chat.</p>;
  if (!payment.livePaymentsEnabled) return <p className="hero-sub">on-chain payments aren't enabled on this server yet.</p>;
  return null;
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="card-row">
      <span className="card-label">{label}</span>
      <span className="card-value">{value}</span>
    </div>
  );
}

const STATUS_WORD: Record<string, string> = {
  requested: "waiting for 👍 in chat",
  prepared: "waiting for 👍 in chat",
  submitted: "submitted",
  settled: "paid on chain",
  expired: "expired",
  failed: "failed",
};

function StatusPill({ status }: { status: string }) {
  const tone =
    status === "settled"
      ? "badge-emerald"
      : status === "failed" || status === "expired"
        ? "badge-chip"
        : status === "submitted"
          ? "badge-ink"
          : "badge-outline";
  return <span className={`badge ${tone}`}>{STATUS_WORD[status] ?? status}</span>;
}

const isOpen = (status: string) => status === "requested" || status === "prepared";

async function token(session: { accessToken(): Promise<string | null> }): Promise<string> {
  const value = await session.accessToken();
  if (!value) throw new ApiError(401);
  return value;
}

function paymentProblem(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 401) return "sign in didn't stick. try again.";
    if (e.status === 403) return "this payment isn't yours.";
    if (e.status === 404) return "that payment's gone. check the chat.";
    if (e.status === 410) return "this payment expired. ask focal for a new one in the chat.";
    if (e.status === 503) return "on-chain payments aren't enabled on this server yet.";
  }
  return "couldn't reach focal. try again.";
}

function short(value: string): string {
  return value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
}
