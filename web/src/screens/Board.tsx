// /g/:groupId: the group's board. The record comes first (who's been right, ranked), then money and only money with
// where it came from, then the receipts. Every standing opens that member's profile with the same share key.
import { useEffect, useState } from "react";
import { ApiError } from "../api.ts";
import { CallToAction, Loading, NightPage, Problem, ReceiptRows, Standings } from "../components/Record.tsx";
import { profileHref, signedView, when } from "../lib/record.ts";
import { demoGroupId, fetchBoard, type PublicBoardResponse } from "../public-api.ts";

/** A board by its share key: the board, a failure line, and a retry. Shared with a member's profile. */
export function useBoard(groupId: string, key: string | null, memberId?: string) {
  const [board, setBoard] = useState<PublicBoardResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    fetchBoard(groupId, key, memberId).then(
      (next) => {
        if (live) setBoard(next);
      },
      (e: unknown) => {
        if (!live) return;
        setError(e instanceof ApiError && e.status === 404 ? "that group's board doesn't exist, or the link is missing its key." : "couldn't load the board. try again.");
      },
    );
    return () => {
      live = false;
    };
  }, [groupId, key, memberId, loads]);
  return { board, error, retry: () => setLoads((n) => n + 1) };
}

export function Board({ groupId, shareKey = null }: { groupId: string; shareKey?: string | null }) {
  const { board, error, retry } = useBoard(groupId, shareKey);
  return (
    <NightPage label="group board" links={[{ label: "demo", href: "/demo" }]}>
      {!board && !error && <Loading what="the board" />}
      {error && !board && <Problem title="no board here" line={error} onRetry={retry} />}
      {board && <BoardBody board={board} shareKey={shareKey} />}
    </NightPage>
  );
}

function BoardBody({ board, shareKey }: { board: PublicBoardResponse; shareKey: string | null }) {
  const standings = board.standings;
  const baskets = [...board.leaderboard].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      <header className="rc-head">
        <p className="rc-eyebrow">group board</p>
        <h1 className="rc-title">{board.groupLabel}</h1>
        <p className="rc-head-meta num">
          updated {when(board.updatedAt)} ·{" "}
          <a className="b-link" href={board.cardPngUrl} download="bluff-board.png">
            download board
          </a>
        </p>
      </header>

      <CallToAction telegramUrl={board.telegramUrl} demo={board.groupId === demoGroupId} />

      {standings && (
        <section className="rc-section" aria-labelledby="record-title">
          <div className="rc-section-head">
            <h2 className="rc-h2" id="record-title">
              the record
            </h2>
            <span className="rc-count num">{standings.filter(({ accuracyPct }) => accuracyPct !== null).length} ranked</span>
          </div>
          <p className="rc-provenance">calls graded right or wrong against the market they named. no money in this ranking.</p>
          {standings.length === 0 ? (
            <p className="rc-empty">no graded calls yet. the record starts when the first one settles.</p>
          ) : (
            <Standings rows={standings} hrefFor={(memberId) => profileHref(board.groupId, memberId, shareKey)} />
          )}
        </section>
      )}

      <section className="rc-section" aria-labelledby="receipts-title">
        <div className="rc-section-head">
          <h2 className="rc-h2" id="receipts-title">
            recent receipts
          </h2>
          <span className="rc-count num">{board.receipts.filter((receipt) => receipt.status === "stamped").length} on solana</span>
        </div>
        {board.receipts.length === 0 ? (
          <p className="rc-empty">no receipts yet. say something worth backing.</p>
        ) : (
          <ReceiptRows receipts={board.receipts} />
        )}
      </section>

      <section className="rc-section" aria-labelledby="money-title">
        <div className="rc-section-head">
          <h2 className="rc-h2" id="money-title">
            money down
          </h2>
          <span className="rc-count num">{baskets.length} with baskets</span>
        </div>
        <p className="rc-provenance">p&amp;l on baskets members called through bluff.</p>
        {baskets.length === 0 ? (
          <p className="rc-empty">no money down yet. someone has to go first.</p>
        ) : (
          <ul className="rc-money">
            {baskets.map((row, index) => {
              const pnl = signedView(row.pnlLabel);
              return (
                <li className="rc-money-row" key={index}>
                  <span className="rc-who">
                    <span className="rc-name">{row.name}</span>
                    <span className="rc-sub num">
                      {row.volumeLabel} in · {row.openCount} open · {row.closedCount} closed
                      {row.mode && ` · ${row.mode === "mixed" ? "live and paper" : row.mode}`}
                    </span>
                  </span>
                  <span className={`rc-pnl num tone-${pnl.tone}`}>{pnl.text}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {board.rivalries.length > 0 && (
        <section className="rc-section" aria-labelledby="rivalries-title">
          <div className="rc-section-head">
            <h2 className="rc-h2" id="rivalries-title">
              call vs fade
            </h2>
            <span className="rc-count num">{board.rivalries.filter((rivalry) => !rivalry.settled).length} active</span>
          </div>
          <ul className="rc-rivals">
            {board.rivalries.map((rivalry) => (
              <li className="rc-rival" key={rivalry.offerId}>
                <p className="rc-quote">“{rivalry.quote}”</p>
                <p className="rc-meta">
                  {rivalry.subject} · {leaderLabel(rivalry.leader, rivalry.settled)}
                </p>
                <div className="rc-rival-sides">
                  <Side label="callers" people={rivalry.callers} />
                  <Side label="faders" people={rivalry.faders} />
                </div>
                <a className="b-link rc-meta" href={rivalry.cardPngUrl} download="bluff-rivalry.png">
                  rivalry card
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {board.allTalk.length > 0 && (
        <section className="rc-section" aria-labelledby="talk-title">
          <div className="rc-section-head">
            <h2 className="rc-h2" id="talk-title">
              all talk
            </h2>
            <span className="rc-count num">$0 down</span>
          </div>
          <ul className="rc-receipts">
            {board.allTalk.map((row, index) => (
              <li className="rc-receipt" key={index}>
                <span className="rc-receipt-top">
                  <span className="rc-name">{row.name}</span>
                  <span className="rc-meta num">
                    {row.beliefsLogged} {row.beliefsLogged === 1 ? "take" : "takes"}
                    {row.hitRatePct === null ? "" : ` · ${Math.round(row.hitRatePct)}% right`}
                  </span>
                </span>
                <span className="rc-quote">“{row.latestQuote}”</span>
                <span className="rc-meta num">latest {when(row.latestAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="rc-foot">talk is free. positions aren't.</p>
    </>
  );
}

function Side({ label, people }: { label: string; people: PublicBoardResponse["rivalries"][number]["callers"] }) {
  return (
    <div className="rc-rival-side">
      <p className="rc-eyebrow">{label}</p>
      {people.length === 0 ? (
        <p className="rc-meta">nobody.</p>
      ) : (
        <ul className="rc-rival-people">
          {people.map((person) => {
            const pnl = signedView(person.pnlLabel);
            return (
              <li key={`${person.name}-${person.amountLabel}`}>
                <span>{person.name}</span>
                <span className="num">
                  {person.amountLabel} · <span className={`tone-${pnl.tone}`}>{pnl.text}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function leaderLabel(leader: "callers" | "faders" | "tied", settled: boolean): string {
  const state = settled ? "settled · " : "";
  if (leader === "callers") return `${state}callers ahead`;
  if (leader === "faders") return `${state}faders ahead`;
  return `${state}all square`;
}
