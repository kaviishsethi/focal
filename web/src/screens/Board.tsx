// /g/:groupId: what the group has on the line. Members with money down rank by profit; members
// with takes and nothing else get their own board. Every row links back to the receipt it came from.
import { useEffect, useState } from "react";
import chip from "../../../docs/brand/bluff-poker-face.svg";
import { ApiError } from "../api.ts";
import { fetchBoard, type PublicBoardResponse } from "../public-api.ts";

export function Board({ groupId }: { groupId: string }) {
  // A real group's link carries its share key; the server's card link carries it on.
  const key = new URLSearchParams(window.location.search).get("k");
  const [board, setBoard] = useState<PublicBoardResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);

  useEffect(() => {
    let live = true;
    setError(null);
    fetchBoard(groupId, key).then(
      (next) => {
        if (live) setBoard(next);
      },
      (e: unknown) => {
        if (!live) return;
        setError(e instanceof ApiError && e.status === 404 ? "that group's board doesn't exist yet." : "couldn't load the board. try again.");
      },
    );
    return () => {
      live = false;
    };
  }, [groupId, key, loads]);

  return (
    <main className="wide-page board-page">
      <nav className="site-bar">
        <a className="site-mark" href="/">
          <img src={chip} alt="" width={28} height={28} />
          <span>bluff</span>
        </a>
        <span className="bar-spacer" />
        {board && (
          <a className="bar-link" href={board.cardPngUrl} download="bluff-board.png">
            download board
          </a>
        )}
        <a className="bar-link" href="/demo">
          live demo
        </a>
      </nav>

      {!board && !error && <p className="page-note" aria-busy="true">loading the board…</p>}

      {error && (
        <div className="empty-state">
          <p className="empty-title">no board here</p>
          <p className="empty-sub">{error}</p>
          <button className="button-ghost" type="button" onClick={() => setLoads((n) => n + 1)}>
            try again
          </button>
        </div>
      )}

      {board && (
        <>
          <header className="board-head">
            <img className="board-mark" src={chip} alt="" width={44} height={44} />
            <div>
              <p className="kicker">group scoreboard</p>
              <h1 className="board-title">{board.groupLabel}</h1>
              <p className="board-sub">updated {when(board.updatedAt)} · every number is from the chat.</p>
            </div>
          </header>
          <BoardSections board={board} />
          <p className="fineprint board-foot">talk is free. positions aren't.</p>
        </>
      )}
    </main>
  );
}

/** The board's five sections, shared by the page and the demo's inspector. */
export function BoardSections({ board, compact = false }: { board: PublicBoardResponse; compact?: boolean }) {
  return (
    <div className={`board-grid${compact ? " compact" : ""}`}>
      <section className="panel" aria-labelledby="leaderboard-title">
        <div className="panel-head">
          <h2 className="panel-title" id="leaderboard-title">
            skin in the game
          </h2>
          <span className="panel-count">{board.leaderboard.length} ranked</span>
        </div>
        {board.leaderboard.length === 0 ? (
          <p className="panel-empty">no money down yet. someone has to go first.</p>
        ) : (
          <div className="table-scroll">
            <table className="board-table">
              <thead>
                <tr>
                  <th scope="col" className="rank-col">
                    #
                  </th>
                  <th scope="col">member</th>
                  <th scope="col" className="num">
                    p&amp;l
                  </th>
                  <th scope="col" className="num opt">
                    volume
                  </th>
                  <th scope="col" className="num opt">
                    open
                  </th>
                  <th scope="col" className="num opt">
                    closed
                  </th>
                  <th scope="col" className="num">
                    hit rate
                  </th>
                </tr>
              </thead>
              <tbody>
                {board.leaderboard.map((row, index) => (
                  <tr key={row.handleHash}>
                    <td className="rank-col rank">{String(index + 1).padStart(2, "0")}</td>
                    <td>
                      <span className="member-name">{row.name}</span>
                      <span className="member-sub">
                        {row.beliefsLogged} {row.beliefsLogged === 1 ? "belief" : "beliefs"} logged
                      </span>
                    </td>
                    <td className={`num delta-${row.pnlDirection}`}>{row.pnlLabel}</td>
                    <td className="num opt">{row.volumeLabel}</td>
                    <td className="num opt">{row.openCount}</td>
                    <td className="num opt">{row.closedCount}</td>
                    <td className="num">{percent(row.hitRatePct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="all-talk-title">
        <div className="panel-head">
          <h2 className="panel-title" id="all-talk-title">
            all talk <span className="panel-aside">$0 down</span>
          </h2>
          <span className="panel-count">{board.allTalk.length} with takes</span>
        </div>
        {board.allTalk.length === 0 ? (
          <p className="panel-empty">nobody's been right without paying for it. yet.</p>
        ) : (
          <ul className="talk-list">
            {board.allTalk.map((row) => (
              <li className="talk-row" key={row.handleHash}>
                <div className="talk-head">
                  <span className="member-name">{row.name}</span>
                  <span className="talk-stats">
                    {row.beliefsLogged} {row.beliefsLogged === 1 ? "take" : "takes"} · {percent(row.hitRatePct)} right
                  </span>
                </div>
                <blockquote className="talk-quote">“{row.latestQuote}”</blockquote>
                <p className="receipt-meta">latest {when(row.latestAt)}</p>
              </li>
            ))}
          </ul>
        )}
        <p className="panel-foot">right, but never put a dollar on it.</p>
      </section>

      <section className="panel" aria-labelledby="rivalries-title">
        <div className="panel-head">
          <h2 className="panel-title" id="rivalries-title">
            head-to-head <span className="panel-aside">call vs fade</span>
          </h2>
          <span className="panel-count">{board.rivalries.length} live</span>
        </div>
        {board.rivalries.length === 0 ? (
          <p className="panel-empty">no callers against faders yet. give it a day.</p>
        ) : (
          <div className="rivalry-grid">
            {board.rivalries.map((rivalry) => (
              <article className="rival-card" key={rivalry.offerId}>
                <blockquote className="rival-quote">“{rivalry.quote}”</blockquote>
                <p className="rival-subject">
                  {rivalry.subject} · {leaderLabel(rivalry.leader, rivalry.settled)}
                </p>
                <div className="rival-sides">
                  <div className={`rival-side${rivalry.leader === "callers" ? " leading" : ""}`}>
                    <p className="rival-label">callers</p>
                    <People people={rivalry.callers} />
                  </div>
                  <div className={`rival-side${rivalry.leader === "faders" ? " leading" : ""}`}>
                    <p className="rival-label">faders</p>
                    <People people={rivalry.faders} />
                  </div>
                </div>
                <a className="rival-link" href={rivalry.cardPngUrl} download="bluff-rivalry.png">
                  rivalry card ↗
                </a>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="wagers-title">
        <div className="panel-head">
          <h2 className="panel-title" id="wagers-title">
            loser-pays dinner
          </h2>
          <span className="panel-count">{board.wagers.length} on the table</span>
        </div>
        {board.wagers.length === 0 ? (
          <p className="panel-empty">no dinner on the line. someone make a call.</p>
        ) : (
          <ul className="wager-list">
            {board.wagers.map((wager) => (
              <li className="wager-row" key={wager.id}>
                <div className="wager-top">
                  <span className="wager-desc">{wager.description}</span>
                  <span className="wager-amount">{wager.amountLabel}</span>
                </div>
                <p className="wager-summary">{wager.summary}</p>
                <div className="wager-foot">
                  <span className={`wager-status status-${wager.status}`}>{statusLabel(wager.status)}</span>
                  {wager.winnerName && wager.loserName && (
                    <span className="wager-result">
                      {wager.winnerName} won. {wager.loserName} pays.
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-labelledby="receipts-title">
        <div className="panel-head">
          <h2 className="panel-title" id="receipts-title">
            stamped receipts
          </h2>
          <span className="panel-count">{board.receipts.length} on solana</span>
        </div>
        {board.receipts.length === 0 ? (
          <p className="panel-empty">no beliefs stamped yet. say something worth backing.</p>
        ) : (
          <ul className="receipt-feed">
            {board.receipts.map((receipt) => (
              <li key={receipt.beliefId}>
                <a className="receipt-row" href={receipt.url || `/r/${receipt.shortHash}`}>
                  <span className={`status-dot status-${receipt.status}`} role="img" aria-label={`receipt ${receipt.status}`} />
                  <span className="receipt-row-main">
                    <span className="receipt-row-top">
                      <span className="member-name">{receipt.memberName}</span>
                      <span className="hash-chip mono">{receipt.shortHash}</span>
                    </span>
                    <span className="receipt-quote-sm">“{receipt.quote}”</span>
                    <span className="receipt-meta">{when(receipt.beliefAt)}</span>
                  </span>
                  <span className="receipt-arrow" aria-hidden="true">
                    ↗
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function People({ people }: { people: PublicBoardResponse["rivalries"][number]["callers"] }) {
  if (people.length === 0) return <p className="rival-empty">nobody.</p>;
  return (
    <ul className="rival-people">
      {people.map((person) => (
        <li className="rival-person" key={`${person.name}-${person.amountLabel}`}>
          <span>{person.name}</span>
          <span className="rival-numbers">
            {person.amountLabel} · <span className={pnlClass(person.pnlLabel)}>{person.pnlLabel}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A rivalry only has the label, so the sign decides the colour. */
function pnlClass(label: string): string {
  const value = label.trim();
  if (value.startsWith("-") || value.startsWith("−")) return "delta-down";
  return value.startsWith("+") ? "delta-up" : "delta-flat";
}

function percent(value: number | null): string {
  return value === null ? "—" : `${Math.round(value)}%`;
}

function leaderLabel(leader: "callers" | "faders" | "tied", settled: boolean): string {
  const state = settled ? "settled · " : "";
  if (leader === "callers") return `${state}callers ahead`;
  if (leader === "faders") return `${state}faders ahead`;
  return `${state}all square`;
}

function statusLabel(status: PublicBoardResponse["wagers"][number]["status"]): string {
  if (status === "active") return "live";
  if (status === "cancelled") return "called off";
  return status;
}

/** A lowercase, local date: "dec 2, 4:05 pm". */
function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).toLowerCase();
}
