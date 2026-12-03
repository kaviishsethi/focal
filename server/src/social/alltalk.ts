// The all talk board: members who keep logging beliefs and never put a dollar on one. Anyone with a
// basket, or a belief marked called, isn't on it. Ordered by how much they've said, then by how
// often they were right.
import { cleanChatText } from "../basket/render.ts";
import { evaluateBeliefOutcome, hitRatePct, inGroup } from "./scores.ts";
import type { ScoreInput } from "./scores.ts";
import type { AllTalkRow } from "./types.ts";

export function computeAllTalkBoard({
  members, trades, snapshots, marks, resolvedMarkets, groupId, now = Date.now(),
}: ScoreInput): AllTalkRow[] {
  const groupTrades = inGroup(trades, groupId);
  const groupSnapshots = inGroup(snapshots, groupId);
  const rows: AllTalkRow[] = [];
  for (const { handle, name } of members) {
    const beliefs = groupSnapshots.filter((snap) => snap.memberId === handle);
    if (!beliefs.length) continue;
    const ownTrades = groupTrades.filter((trade) => trade.handle === handle);
    const calledCount = ownTrades.length + beliefs.filter((snap) => snap.called).length;
    if (calledCount > 0) continue;
    let scored = 0;
    let right = 0;
    for (const snap of beliefs) {
      const outcome = evaluateBeliefOutcome(snap, marks, resolvedMarkets, now);
      if (outcome?.scored !== true) continue;
      scored += 1;
      if (outcome.right) right += 1;
    }
    const latest = beliefs.reduce((last, snap) => (snap.at > last.at ? snap : last));
    rows.push({
      handle,
      name,
      beliefsLogged: beliefs.length,
      calledCount,
      beliefsScored: scored,
      beliefsRight: right,
      hitRatePct: hitRatePct(right, scored),
      latestQuote: cleanChatText(latest.quote),
      latestAt: latest.at,
    });
  }
  return rows.sort((a, b) => {
    if (a.beliefsLogged !== b.beliefsLogged) return b.beliefsLogged - a.beliefsLogged;
    if (a.hitRatePct !== b.hitRatePct) {
      if (a.hitRatePct === null) return 1;
      if (b.hitRatePct === null) return -1;
      return b.hitRatePct - a.hitRatePct;
    }
    return a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0;
  });
}
