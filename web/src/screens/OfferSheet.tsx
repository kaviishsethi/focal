// One screen: the quote, the belief, one row per leg, total and max loss, one button.
// Follows fomo's buy sheet (oth_81kps), thinkorswim's order ticket with removable legs
// (oth_xtddj), Webull's event contract card (oth_xgzax) and Backpack's insufficient-balance
// button (oth_xj5li). No review screen, no confirm dialog.
import { useCallback, useEffect, useState } from "react";
import type { LegView, OfferView } from "../contract.ts";
import { baseUnitsToCentsUp, formatUsd, toBaseUnits, USDC_DECIMALS } from "../money.ts";
import { useSession } from "../session.ts";
import { ActionBar, Header, problem, Toast, useApi } from "../ui.tsx";
import { AddFunds } from "./AddFunds.tsx";

export function OfferSheet({ offerId }: { offerId: string }) {
  const session = useSession();
  const api = useApi();
  const [offer, setOffer] = useState<OfferView | null>(null);
  const [loadFailed, setLoadFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [funding, setFunding] = useState<string | null>(null);

  useEffect(() => {
    api.getOffer(offerId).then(setOffer, (e: unknown) => setLoadFailed(problem(e)));
  }, [api, offerId]);

  const live = offer?.mode === "live";
  const refreshBalance = useCallback(async () => {
    const b = await session.usdcBalance();
    setBalance(b);
    return b;
  }, [session]);
  useEffect(() => {
    if (live && session.address) refreshBalance().catch(() => setBalance(null));
  }, [live, session.address, refreshBalance]);

  if (!offer) {
    return (
      <main className="page">
        <Header />
        {loadFailed && <p className="page-note">{loadFailed}</p>}
      </main>
    );
  }

  const needed = toBaseUnits(offer.totalUsd, USDC_DECIMALS);
  const short = live && balance !== null && balance < needed;
  const openFunding = (have: bigint) => setFunding(baseUnitsToCentsUp(needed - have, USDC_DECIMALS));

  async function call() {
    if (!offer) return;
    setError(null);
    if (short && balance !== null) return openFunding(balance);
    setBusy("call");
    try {
      if (!(await session.signIn())) return;
      if (live) {
        const have = await refreshBalance();
        if (have < needed) return openFunding(have);
      }
      const result = await api.callOffer(offer.offerId);
      if (result.mode === "paper") setToast("on paper. no money moved.");
      else setError("live calls aren't open yet.");
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(null);
    }
  }

  async function drop(leg: LegView) {
    if (!offer) return;
    setError(null);
    setBusy(leg.id);
    try {
      setOffer(await api.dropLeg(offer.offerId, leg.id));
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(null);
    }
  }

  const open = offer.status === "open";
  const canDrop = open && offer.legs.length > 1;

  return (
    <main className="page">
      <Header />
      <blockquote className="quote">{offer.quote}</blockquote>
      <p className="belief">{offer.summary}</p>

      <ul className="card legs">
        {offer.legs.map((leg) => (
          <Leg key={leg.id} leg={leg} onDrop={canDrop ? () => drop(leg) : undefined} busy={busy === leg.id} />
        ))}
      </ul>

      <dl className="totals">
        <div>
          <dt>total</dt>
          <dd>{formatUsd(offer.totalUsd)}</dd>
        </div>
        <div>
          <dt>max loss</dt>
          <dd>{formatUsd(offer.maxLossUsd)}</dd>
        </div>
      </dl>
      {offer.pricesNote && <p className="prices-note">{offer.pricesNote}</p>}

      {open ? (
        <ActionBar
          label={offer.mode === "paper" ? "Call on paper" : short ? "Add funds" : "Call"}
          busy={busy === "call"}
          onPress={call}
          error={error}
        />
      ) : (
        <ActionBar
          note={offer.status === "expired" ? "this offer expired." : offer.mode === "paper" ? "called on paper." : "called."}
          error={error}
        />
      )}

      <Toast
        message={toast}
        onDone={() => {
          setToast(null);
          setOffer((o) => (o ? { ...o, status: "called" } : o));
        }}
      />
      {funding !== null && (
        <AddFunds
          initialAmount={funding}
          onClose={() => {
            setFunding(null);
            refreshBalance().catch(() => setBalance(null));
          }}
        />
      )}
    </main>
  );
}

function Leg({ leg, onDrop, busy }: { leg: LegView; onDrop?: () => void; busy: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const event = leg.event;
  return (
    <li className="leg">
      <div className="leg-row">
        {event ? (
          <button type="button" className="leg-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <span className="leg-text">
              <span className="leg-line">{leg.line}</span>
              <span className="leg-reason">{leg.reason}</span>
            </span>
            <svg className="chevron" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path d="M7 10l5 5 5-5" />
            </svg>
          </button>
        ) : (
          <div className="leg-text">
            <span className="leg-line">{leg.line}</span>
            <span className="leg-reason">{leg.reason}</span>
          </div>
        )}
        {onDrop && (
          <button type="button" className="drop" aria-label={`drop ${leg.line}`} disabled={busy} onClick={onDrop}>
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
              <circle cx="12" cy="12" r="11" />
              <path d="M7 12h10" />
            </svg>
          </button>
        )}
      </div>
      {event && expanded && (
        <div className="event">
          <p className="event-question">{event.question}</p>
          <p className="event-meta">
            <span>
              {event.outcome} · {event.priceCents}¢
            </span>
            <span>closes {formatClose(event.closes)}</span>
          </p>
        </div>
      )}
    </li>
  );
}

const closeFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const formatClose = (iso: string) => closeFormat.format(new Date(iso)).toLowerCase();
