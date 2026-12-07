// The landing: one line of nav, a short pitch, the live Belief → Portfolio studio as the product frame, then three
// quiet sections (the DM, the guard, the group) and a one-row footer. The group proof is read from the server, or says
// plainly that there's nothing yet.
import { useEffect, useState, type ReactNode } from "react";
import mark from "../../../docs/brand/focal-mark-mid.svg";
import { FocalIris } from "../components/FocalIris.tsx";
import { PortfolioStudio } from "../components/PortfolioBuild.tsx";
import { ago, SOURCE_NAME } from "../lib/cards.ts";
import { fetchBoard, fetchPublicTakes, type PublicBoardResponse, type PublicTakeResponse } from "../public-api.ts";
import "../landing.css";

const BOARD_ID = "demo-harbor-crew";

type Load<T> = T | "loading" | "unavailable";

export function Landing() {
  const [takes, setTakes] = useState<Load<PublicTakeResponse[]>>("loading");
  const [board, setBoard] = useState<Load<PublicBoardResponse>>("loading");

  useEffect(() => {
    let live = true;
    fetchBoard(BOARD_ID, null).then((b) => live && setBoard(b), () => live && setBoard("unavailable"));
    fetchPublicTakes().then((t) => live && setTakes(t.takes), () => live && setTakes("unavailable"));
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className="lp brand brand-calm">
      <header className="lp-nav">
        <nav className="lp-row" aria-label="main">
          <Lockup />
          <span className="lp-nav-links">
            <a className="lp-nav-link" href="/demo">Demo</a>
            <a className="lp-nav-link lp-nav-wide" href="/dashboard">Dashboard</a>
            <a className="calm-btn calm-btn-sm" href="/setup">Text focal</a>
          </span>
        </nav>
      </header>
      <main>
        <section className="lp-hero lp-row" aria-labelledby="lp-title">
          <FocalIris className="lp-iris" />
          <h1 id="lp-title" className="lp-title">
            <span>Where conviction</span> <span>comes into focus.</span>
          </h1>
          <p className="lp-sub">Your proactive investing assistant in iMessage and group chats, settled on Solana.</p>
          <div className="lp-cta">
            <a className="calm-btn calm-btn-ink" href="/setup">Text focal</a>
            <a className="calm-btn" href="/demo">Try demo</a>
          </div>
        </section>
        <div className="lp-frame lp-row">
          <PortfolioStudio />
        </div>
        <Section id="lp-dm" title="Text focal directly. Own the portfolio." line="Spot tokens, 1x perps, and event markets priced on demand, with proactive position check-ins.">
          <Thread />
        </Section>
        <Section id="lp-safety" title="Nothing moves until you confirm." line="Non-custodial Privy wallet. Every trade capped to the dollar you type.">
          <ul className="lp-facts">
            {["Confirm-only signing", "Zero open transfer authority", "Pause or revoke in one tap"].map((fact) => (
              <li key={fact}>
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                </svg>
                {fact}
              </li>
            ))}
          </ul>
        </Section>
        <Section id="lp-group" title="Proactive in your group chats too." line="Stamps calls on Solana, drops priced cards on a lull, and settles USDC tabs.">
          <Proof takes={takes} board={board} />
        </Section>
      </main>
      <footer className="lp-foot lp-row">
        <Lockup />
        <nav className="lp-foot-links" aria-label="site">
          <a href="/demo">Demo</a>
          <a href="/dashboard">Dashboard</a>
          <a href="/setup">Setup</a>
          <a href="/access">Access</a>
        </nav>
        <span className="lp-foot-copy">© 2026 focal</span>
      </footer>
    </div>
  );
}

function Lockup() {
  return (
    <a className="lp-lockup" href="/" aria-label="focal home">
      <img src={mark} alt="" width={24} height={24} />
      <span>focal</span>
    </a>
  );
}

function Section({ id, title, line, children }: { id: string; title: string; line: string; children: ReactNode }) {
  return (
    <section className="lp-section lp-row" aria-labelledby={`${id}-title`}>
      <header className="lp-section-head">
        <h2 id={`${id}-title`} className="lp-h2">{title}</h2>
        <p className="lp-line">{line}</p>
      </header>
      {children}
    </section>
  );
}

// --- The DM, drawn ---------------------------------------------------------------------------------------------

/** Equal weights, as the code splits them: three holdings, a third each. */
const THREAD_HOLDINGS = [
  ["SOL · Spot", "33.3%"],
  ["JUP · Spot", "33.3%"],
  ["NVDA · 1x Long", "33.3%"],
] as const;

function Thread() {
  return (
    <figure className="lp-thread" aria-label="an iMessage thread with focal">
      <p className="lp-bubble lp-out">AI infra + Solana DeFi, no TSLA</p>
      <div className="lp-bubble lp-in lp-card">
        <p className="lp-card-name">AI infra + Solana DeFi</p>
        <ul>
          {THREAD_HOLDINGS.map(([name, share]) => (
            <li key={name}>
              <span>{name}</span>
              <span className="num">{share}</span>
            </li>
          ))}
        </ul>
        <p className="lp-card-foot">TSLA left out</p>
      </div>
      <p className="lp-bubble lp-out">invest 100</p>
      <p className="lp-bubble lp-in">Filled on Solana.</p>
    </figure>
  );
}

// --- Group proof, live -----------------------------------------------------------------------------------------

function Proof({ takes, board }: { takes: Load<PublicTakeResponse[]>; board: Load<PublicBoardResponse> }) {
  const now = Date.now();
  return (
    <div className="lp-proof">
      <section aria-labelledby="lp-takes-title">
        <h3 id="lp-takes-title" className="lp-h3">Public takes</h3>
        {Array.isArray(takes) && takes.length ? (
          <ul className="lp-list">
            {takes.slice(0, 4).map((take) => (
              <li key={take.id}>
                <a className="lp-list-row" href={`/t/${encodeURIComponent(take.id)}`}>
                  <span className="lp-quote">“{take.quote}”</span>
                  <span className="lp-meta">
                    {take.authorName} · {SOURCE_NAME[take.source]} · {ago(take.createdAt, now)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="lp-empty" role="status">
            {takes === "unavailable" ? "Public takes are unavailable right now." : takes === "loading" ? "Loading public takes…" : "No public takes yet."}
          </p>
        )}
      </section>
      <section aria-labelledby="lp-board-title">
        <h3 id="lp-board-title" className="lp-h3">{typeof board === "object" ? board.groupLabel : "Group board"}</h3>
        {typeof board !== "object" ? (
          <p className="lp-empty" role="status">{board === "loading" ? "Loading the board…" : "The board is unavailable right now."}</p>
        ) : board.leaderboard.length || board.receipts.length ? (
          <>
            {board.leaderboard.length > 0 && (
              <ol className="lp-list" aria-label="standings">
                {board.leaderboard.slice(0, 3).map((row, i) => (
                  <li key={row.name} className="lp-list-row lp-standing">
                    <span className="lp-rank num">{i + 1}</span>
                    <span className="lp-quote">{row.name}</span>
                    <span className={`num tone-${row.pnlDirection === "up" ? "gain" : row.pnlDirection === "down" ? "loss" : "flat"}`}>
                      {row.pnlLabel.replace(/^-/, "−")}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {board.receipts.length > 0 && (
              <ul className="lp-list" aria-label="receipts">
                {board.receipts.slice(0, 3).map((r) => (
                  <li key={r.beliefId}>
                    <a className="lp-list-row" href={r.url}>
                      <span className="lp-quote">“{r.quote}”</span>
                      <span className="lp-meta">
                        {r.memberName} · {r.status === "stamped" ? "stamped on Solana" : "logged"} · #{r.shortHash.slice(0, 6)}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <a className="calm-link lp-more" href={`/g/${BOARD_ID}`}>See the full board</a>
          </>
        ) : (
          <p className="lp-empty" role="status">No one’s on the board yet.</p>
        )}
      </section>
    </div>
  );
}
