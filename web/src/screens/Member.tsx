// /g/:groupId/member/:memberId: one member's record and their receipts in this group. It reads the same board with
// the same share key and finds the member by their opaque ID only, never by name: two members can be called "sam".
import { Avatar, CallToAction, Loading, NightPage, Problem, ReceiptRows } from "../components/Record.tsx";
import { accuracyLabel, boardHref, receiptsOf, recordLabel, streakView } from "../lib/record.ts";
import { demoGroupId, type PublicBoardResponse } from "../public-api.ts";
import { useBoard } from "./Board.tsx";

export function Member({ groupId, memberId, shareKey = null }: { groupId: string; memberId: string; shareKey?: string | null }) {
  const { board, error, retry } = useBoard(groupId, shareKey, memberId);
  const back = boardHref(groupId, shareKey);
  return (
    <NightPage label="member profile" links={[{ label: "group board", href: back }]}>
      {!board && !error && <Loading what="the profile" />}
      {error && !board && <Problem title="no board here" line={error} onRetry={retry} />}
      {board && <Profile board={board} memberId={memberId} back={back} />}
    </NightPage>
  );
}

function Profile({ board, memberId, back }: { board: PublicBoardResponse; memberId: string; back: string }) {
  const index = board.standings?.findIndex((row) => row.memberId === memberId) ?? -1;
  const standing = index >= 0 ? board.standings![index]! : null;
  const receipts = receiptsOf(board, memberId);
  // Their name from their record, or from their own receipts when they're not ranked yet.
  const name = standing?.name ?? receipts[0]?.memberName ?? null;
  const backLink = (
    <a className="b-link rc-back" href={back}>
      ← {board.groupLabel}
    </a>
  );

  if (name === null) {
    return (
      <>
        {backLink}
        <Problem title="no member here" line="nobody on this board has that link. it may be from another group." />
      </>
    );
  }

  const streak = standing ? streakView(standing.streak) : null;
  return (
    <>
      {backLink}
      <header className="rc-profile-head">
        <Avatar name={name} size="lg" />
        <div>
          <h1 className="rc-title">{name}</h1>
          <p className="rc-head-meta num">
            {standing && standing.accuracyPct !== null
              ? `#${index + 1} of ${board.standings!.filter(({ accuracyPct }) => accuracyPct !== null).length}`
              : "not ranked yet"} in {board.groupLabel}
          </p>
        </div>
      </header>

      {standing && streak ? (
        <dl className="rc-stats">
          <div className="rc-stat">
            <dt>record</dt>
            <dd className="num">{recordLabel(standing)}</dd>
          </div>
          <div className="rc-stat">
            <dt>right</dt>
            <dd className="num">{accuracyLabel(standing.accuracyPct)}</dd>
          </div>
          <div className="rc-stat">
            <dt>streak</dt>
            <dd className={`num tone-${streak.tone}`} aria-label={streak.spoken}>
              {streak.text}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="rc-empty">no graded calls yet. a record starts when the first one settles.</p>
      )}

      <CallToAction telegramUrl={board.telegramUrl} demo={board.groupId === demoGroupId} />

      <section className="rc-section" aria-labelledby="member-receipts-title">
        <div className="rc-section-head">
          <h2 className="rc-h2" id="member-receipts-title">
            receipts in this group
          </h2>
          <span className="rc-count num">{receipts.length}</span>
        </div>
        {receipts.length === 0 ? (
          <p className="rc-empty">no receipts from {name} on this board yet.</p>
        ) : (
          <ReceiptRows receipts={receipts} showName={false} />
        )}
      </section>
    </>
  );
}
