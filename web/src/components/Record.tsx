// The pieces the board, a member's profile and a receipt share: the dark page, an avatar, the standings, a receipt
// row, a verdict pill and the one call to action. Styles live in record.css, scoped under .rc.
import { useEffect, type ReactNode } from "react";
import type { BoardStanding, Grading, PublicBoardResponse } from "../public-api.ts";
import { accuracyLabel, initials, recordLabel, safeHttps, streakView, verdictView, when } from "../lib/record.ts";
import { BrandHeader, type NavLink } from "./BrandHeader.tsx";
import "./record.css";

/** The dark page: obsidian edge to edge, the night header, a centred column. */
export function NightPage({ links, label, children }: { links: readonly NavLink[]; label: string; children: ReactNode }) {
  useEffect(() => {
    const body = document.body;
    body.classList.add("rc-night");
    return () => body.classList.remove("rc-night");
  }, []);
  return (
    <div className="rc brand brand-dark">
      <BrandHeader night links={[...links, { label: "dashboard", href: "/dashboard" }]} action={false} />
      <main className="rc-main" aria-label={label}>
        {children}
      </main>
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <p className="rc-note" role="status" aria-busy="true">
      loading {what}…
    </p>
  );
}

export function Problem({ title, line, onRetry }: { title: string; line: string; onRetry?: () => void }) {
  return (
    <div className="rc-problem" role="alert">
      <p className="rc-problem-title">{title}</p>
      <p className="rc-problem-line">{line}</p>
      {onRetry && (
        <button className="btn btn-fade" type="button" onClick={onRetry}>
          try again
        </button>
      )}
    </div>
  );
}

export function Avatar({ name, size = "sm" }: { name: string; size?: "sm" | "lg" }) {
  return (
    <span className={`rc-avatar rc-avatar-${size}`} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

/** The record, rank by rank. Each row opens that member's profile. */
export function Standings({ rows, hrefFor }: { rows: readonly BoardStanding[]; hrefFor: (memberId: string) => string }) {
  return (
    <ol className="rc-standings">
      <li className="rc-stand rc-stand-head" aria-hidden="true">
        <span className="rc-rank">#</span>
        <span />
        <span>member</span>
        <span className="rc-col">w–l</span>
        <span className="rc-col">streak</span>
        <span className="rc-acc">right</span>
      </li>
      {rows.map((row, index) => {
        const streak = streakView(row.streak);
        const rank = row.accuracyPct === null ? null : index + 1;
        return (
          <li key={row.memberId}>
            <a
              className={`rc-stand${rank === 1 ? " rc-stand-top" : ""}`}
              href={hrefFor(row.memberId)}
              aria-label={rank === null ? `${row.name}, no graded calls` : `${rank}. ${row.name}: ${recordLabel(row)}, ${accuracyLabel(row.accuracyPct)} right, ${streak.spoken}`}
            >
              <span className="rc-rank num">{rank === null ? "—" : String(rank).padStart(2, "0")}</span>
              <Avatar name={row.name} />
              <span className="rc-who">
                <span className="rc-name">{row.name}</span>
                <span className="rc-sub num">
                  {recordLabel(row)} · <span className={`tone-${streak.tone}`}>{streak.text}</span>
                </span>
              </span>
              <span className="rc-col num">{recordLabel(row)}</span>
              <span className={`rc-col num tone-${streak.tone}`}>{streak.text}</span>
              <span className="rc-acc num">{accuracyLabel(row.accuracyPct)}</span>
            </a>
          </li>
        );
      })}
    </ol>
  );
}

export function VerdictPill({ grading }: { grading: Grading }) {
  const view = verdictView(grading);
  return <span className={`rc-pill rc-pill-${view.word}`}>{view.word}</span>;
}

const STAMP: Record<PublicBoardResponse["receipts"][number]["status"], string> = {
  stamped: "on solana",
  local: "not stamped yet",
  failed: "stamp didn't land",
};

/** Receipts, newest first as the server sends them. `showName` off on a member's own profile. */
export function ReceiptRows({ receipts, showName = true }: { receipts: PublicBoardResponse["receipts"]; showName?: boolean }) {
  return (
    <ul className="rc-receipts">
      {receipts.map((receipt) => (
        <li key={receipt.beliefId}>
          <a className="rc-receipt" href={receipt.url || `/r/${encodeURIComponent(receipt.shortHash)}`}>
            <span className="rc-receipt-top">
              {showName && <span className="rc-name">{receipt.memberName}</span>}
              {receipt.verdict && <VerdictPill grading={receipt.verdict} />}
              <span className="rc-hash addr">{receipt.shortHash}</span>
            </span>
            <span className="rc-quote">“{receipt.quote}”</span>
            {receipt.verdict && <span className="rc-meta">{verdictView(receipt.verdict).call}</span>}
            <span className="rc-meta num">
              {when(receipt.beliefAt)} · {STAMP[receipt.status]}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/**
 * The one call to action: the group's Telegram when the server gave its link, the demo for the demo group, and
 * nothing otherwise. Nobody is invited anywhere the server didn't name.
 */
export function CallToAction({ telegramUrl, demo }: { telegramUrl?: string; demo: boolean }) {
  const telegram = safeHttps(telegramUrl);
  if (telegram) {
    return (
      <section className="rc-cta" aria-label="make your call">
        <p className="rc-cta-line">Make your call in Telegram.</p>
        <a className="btn btn-call rc-cta-btn" href={telegram} target="_blank" rel="noreferrer">
          Open Telegram
        </a>
      </section>
    );
  }
  if (!demo) return null;
  return (
    <section className="rc-cta rc-cta-demo" aria-label="try the demo">
      <p className="rc-cta-line">
        <span className="rc-demo-tag">demo</span> a sample group with fake money. play it yourself.
      </p>
      <a className="btn btn-fade rc-cta-btn" href="/demo">
        open the demo
      </a>
    </section>
  );
}
