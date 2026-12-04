// /r/:id: one belief as the group saw it, the card it became, and the proof it was stamped.
// Nothing here signs in: the link is the receipt.
import { useCallback, useEffect, useRef, useState } from "react";
import chip from "../../../docs/brand/bluff-poker-face.svg";
import nod from "../../../docs/brand/bluff-nod.svg";
import smirk from "../../../docs/brand/bluff-smirk.svg";
import { ApiError } from "../api.ts";
import { BrandHeader } from "../components/BrandHeader.tsx";
import { demoGroupId, fetchReceipt, type PublicReceiptResponse } from "../public-api.ts";

export function Receipt({ id }: { id: string }) {
  const [receipt, setReceipt] = useState<PublicReceiptResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);

  useEffect(() => {
    let live = true;
    setError(null);
    fetchReceipt(id).then(
      (next) => {
        if (live) setReceipt(next);
      },
      (e: unknown) => {
        if (!live) return;
        setError(e instanceof ApiError && e.status === 404 ? "that receipt doesn't exist. links are forever, typos aren't." : "couldn't load the receipt. try again.");
      },
    );
    return () => {
      live = false;
    };
  }, [id, loads]);

  return (
    <main className="wide-page narrow-page receipt-page with-bh">
      <BrandHeader
        links={[...(receipt?.groupId === demoGroupId ? [{ label: "group board", href: `/g/${demoGroupId}` }] : []), { label: "demo", href: "/demo" }]}
      />

      {!receipt && !error && <p className="page-note" aria-busy="true">loading the receipt…</p>}

      {error && (
        <div className="empty-state">
          <p className="empty-title">no receipt here</p>
          <p className="empty-sub">{error}</p>
          <button className="button-ghost" type="button" onClick={() => setLoads((n) => n + 1)}>
            try again
          </button>
        </div>
      )}

      {receipt && <ReceiptBody receipt={receipt} />}
    </main>
  );
}

function ReceiptBody({ receipt }: { receipt: PublicReceiptResponse }) {
  const [copied, setCopied] = useState(false);
  const local = useLocalCheck(receipt);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const kindLabel = receipt.kind === "price" ? "price belief" : "event belief";
  const trade = receipt.trade;
  // The felt stub says what the stamp is, and "verified" only when both checks hold. Never a fake check.
  const stamp =
    receipt.status === "stamped"
      ? receipt.hashValid && receipt.onChainVerified
        ? "✓ verified on solana"
        : "stamped on solana"
      : receipt.status === "failed"
        ? "the stamp didn't land"
        : "not stamped yet";
  const [sigCopied, setSigCopied] = useState(false);
  const face = trade?.status === "won" ? nod : trade?.status === "lost" ? smirk : chip;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <article className="receipt-grid">
      <div className="receipt-main">
        <header className="receipt-head">
          <div>
            <blockquote className="receipt-quote">“{receipt.quote}”</blockquote>
            <p className="receipt-by">
              {receipt.memberName} · {when(receipt.beliefAt)} · {kindLabel}
            </p>
          </div>
          <img className="receipt-face" src={face} alt="" width={56} height={56} />
        </header>

        <ul className="belief-facts">
          <li className="fact">{beliefLine(receipt)}</li>
          <li className="fact">{receipt.horizon}</li>
          <li className="fact">{receipt.confidence} confidence</li>
        </ul>

        {trade && (
          <section className="trade-summary" aria-label="the basket">
            <div className="trade-head">
              <span className="trade-status">{tradeLabel(trade.status)}</span>
              {trade.pnlLabel && <span className={`trade-pnl delta-${trade.pnlDirection}`}>{trade.pnlLabel}</span>}
            </div>
            {trade.legs.length > 0 ? (
              <ul className="legs">
                {trade.legs.map((leg) => (
                  <li className="leg" key={`${leg.label}-${leg.amountLabel}`}>
                    <span className="leg-label">{leg.label}</span>
                    <span className="leg-amount">{leg.amountLabel}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="leg-empty">no basket. no money down.</p>
            )}
          </section>
        )}

        <figure className="receipt-card-frame">
          <img src={receipt.cardPngUrl} alt={`the bluff card quoting ${receipt.memberName}: “${receipt.quote}”`} />
          <figcaption className="fineprint">this card is the receipt. the quote is verbatim from the chat.</figcaption>
        </figure>

        <div className="receipt-actions">
          <a className="button-primary" href={receipt.cardPngUrl} download={`bluff-${receipt.beliefId.slice(0, 8) || "receipt"}.png`}>
            download the card
          </a>
          <button className="button-ghost" type="button" onClick={copyLink}>
            {copied ? "link copied" : "copy link"}
          </button>
        </div>
      </div>

      <aside className="receipt-side">
        {/* One tear line (BRAND_KIT.md §3): the checks above it, the felt stamp below it as the stub you keep. */}
        <section className="ticket brand receipt-ticket" aria-labelledby="verify-title">
          <div className="ticket-body">
            <div className="verify-head">
              <h2 className="panel-title" id="verify-title">
                solana verification
              </h2>
            </div>

            <dl className="verify-rows">
              <div className="verify-row">
                <dt className="verify-label">sha-256 commitment</dt>
                <dd className="verify-value mono hash">{receipt.commitmentHash}</dd>
              </div>
              <div className="verify-row">
                <dt className="verify-label">memo</dt>
                <dd className="verify-value mono hash">{receipt.memoText}</dd>
              </div>
              <div className="verify-row">
                <dt className="verify-label">hash check</dt>
                <dd className="verify-value">
                  <span className={`badge badge-${receipt.hashValid ? "ink" : "chip"}`}>
                    {receipt.hashValid ? "hash matches" : "hash doesn't match"}
                  </span>
                </dd>
              </div>
              {local !== "none" && (
                <div className="verify-row">
                  <dt className="verify-label">browser sha-256</dt>
                  <dd className="verify-value">
                    <span className={`badge badge-${local === "verified" ? "emerald" : local === "mismatch" ? "chip" : "outline"}`}>
                      {localLabel(local)}
                    </span>
                  </dd>
                </div>
              )}
              <div className="verify-row">
                <dt className="verify-label">on-chain</dt>
                <dd className="verify-value">
                  {receipt.status === "stamped" ? onChainLabel(receipt.onChainVerified) : receipt.status === "failed" ? "didn't land" : "not stamped yet"}
                </dd>
              </div>
              {receipt.signerAddress && (
                <div className="verify-row">
                  <dt className="verify-label">signed by</dt>
                  <dd className="verify-value mono" title={receipt.signerAddress}>
                    {short(receipt.signerAddress)}
                  </dd>
                </div>
              )}
              {receipt.stampedAt && (
                <div className="verify-row">
                  <dt className="verify-label">stamped</dt>
                  <dd className="verify-value">{when(receipt.stampedAt)}</dd>
                </div>
              )}
            </dl>

            <p className="verify-note">
              the hash is sha-256 of the belief's canonical payload. the memo carries it on solana. anyone can check both, forever.
            </p>

            {receipt.canonicalPayloadJson !== null && (
              <details className="payload-details">
                <summary>inspect canonical payload</summary>
                <pre className="payload-json mono">{receipt.canonicalPayloadJson}</pre>
                <p className="verify-note">
                  these exact bytes, utf-8, are what's hashed. this page hashed them in your browser. the group and member are
                  salted hashes: no phone number is in here.
                </p>
              </details>
            )}
          </div>
          <div className="ticket-stub receipt-stamp">
            <p className="receipt-stamp-title">{stamp}</p>
            {receipt.signature && (
              <button
                type="button"
                className="receipt-stamp-sig addr"
                title={receipt.signature}
                onClick={() => {
                  void navigator.clipboard?.writeText(receipt.signature!).then(() => setSigCopied(true), () => undefined);
                }}
              >
                {sigCopied ? "signature copied" : middle(receipt.signature)}
              </button>
            )}
            {receipt.status === "stamped" && receipt.explorerUrl ? (
              <a className="b-link receipt-stamp-link" href={receipt.explorerUrl} target="_blank" rel="noreferrer">
                view on solana explorer ↗
              </a>
            ) : (
              <p className="receipt-stamp-note">
                {receipt.status === "failed"
                  ? "the stamp didn't go through. nothing moved, the hash still works."
                  : "waiting for solana. the hash works now."}
              </p>
            )}
          </div>
        </section>

        <p className="fineprint side-note">bluff never holds a position. the basket is {receipt.memberName}'s, in their own wallet.</p>
      </aside>
    </article>
  );
}

type LocalCheck = "none" | "checking" | "verified" | "mismatch" | "unavailable";

/**
 * The receipt's payload hashed here, in the viewer's browser: verified when its SHA-256 is the
 * commitment and the memo is that commitment's. "none" for an older receipt with no payload shown.
 */
function useLocalCheck(receipt: PublicReceiptResponse): LocalCheck {
  const payload = receipt.canonicalPayloadJson;
  const [check, setCheck] = useState<LocalCheck>(payload === null ? "none" : "checking");
  useEffect(() => {
    if (payload === null) {
      setCheck("none");
      return;
    }
    // crypto.subtle exists only on https and localhost.
    if (!globalThis.crypto?.subtle) {
      setCheck("unavailable");
      return;
    }
    let live = true;
    setCheck("checking");
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload)).then(
      (digest) => {
        if (!live) return;
        const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
        setCheck(hash === receipt.commitmentHash && receipt.memoText === `bluff:v1:${hash}` ? "verified" : "mismatch");
      },
      () => {
        if (live) setCheck("unavailable");
      },
    );
    return () => {
      live = false;
    };
  }, [payload, receipt.commitmentHash, receipt.memoText]);
  return check;
}

function localLabel(check: LocalCheck): string {
  if (check === "verified") return "verified locally";
  if (check === "mismatch") return "doesn't match";
  if (check === "unavailable") return "can't hash here";
  return "checking…";
}

function beliefLine(receipt: PublicReceiptResponse): string {
  if (receipt.kind === "event") {
    const side = receipt.stance === "no" ? "no" : receipt.stance === "yes" ? "yes" : receipt.stance ?? "";
    return receipt.claim ? [side, receipt.claim].filter(Boolean).join(" on ") : side || "event";
  }
  const direction =
    receipt.direction === "down" ? "bearish" : receipt.direction === "up" ? "bullish" : receipt.direction ?? "";
  return [direction, receipt.subject].filter(Boolean).join(" ") || "price";
}

function tradeLabel(status: NonNullable<PublicReceiptResponse["trade"]>["status"]): string {
  if (status === "all_talk") return "all talk · $0 down";
  return `basket ${status}`;
}

function onChainLabel(verified: boolean | null): string {
  if (verified === true) return "checked · memo found";
  if (verified === false) return "not found on chain";
  return "not checked yet";
}

/** A signature's ends, so it fits one line: "5xKq9…r3fP2". */
function middle(signature: string): string {
  return signature.length <= 16 ? signature : `${signature.slice(0, 6)}…${signature.slice(-6)}`;
}

function short(address: string): string {
  return address.length <= 12 ? address : `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** A lowercase, local date: "dec 2, 2026, 4:05 pm". */
function when(ms: number): string {
  return new Date(ms)
    .toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
    .toLowerCase();
}
