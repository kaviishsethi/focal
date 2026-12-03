// Head-to-heads: a card one member called and another faded, scored as the two sides against each
// other. Only a card with someone on both sides is a rivalry; a card nobody faded is just a call.
import type { CardParticipant, Rivalry, RivalryCard } from "./types.ts";

export interface RivalryInput {
  cards: readonly RivalryCard[];
  participants: readonly CardParticipant[];
}

const stakeOf = (rivalry: Rivalry): bigint =>
  [...rivalry.callers, ...rivalry.faders].reduce((sum, participant) => sum + participant.amountMicros, 0n);

const sumPnl = (participants: readonly CardParticipant[]): bigint =>
  participants.reduce((sum, participant) => sum + participant.pnlMicros, 0n);

/** Members on one side with no open trade on the card, only closed ones: they folded. */
export function foldedHandles(side: readonly CardParticipant[]): Set<string> {
  const open = new Set(side.flatMap((participant) => (participant.closed ? [] : [participant.handle])));
  return new Set(side.flatMap((participant) => (open.has(participant.handle) ? [] : [participant.handle])));
}

/** One side with its members still holding first and the folded after, each group in its own order. */
function holdersFirst(side: CardParticipant[]): CardParticipant[] {
  const folded = foldedHandles(side);
  return [...side.filter(({ handle }) => !folded.has(handle)), ...side.filter(({ handle }) => folded.has(handle))];
}

/**
 * Every card with at least one caller and one fader, its two sides totalled, each side listing the
 * members still holding before those who folded. Active rivalries come
 * first, then the biggest stake; the card's id breaks a tie so the order is never input order.
 */
export function computeRivalries({ cards, participants }: RivalryInput): Rivalry[] {
  const byOffer = new Map<string, CardParticipant[]>();
  for (const participant of participants) {
    const side = byOffer.get(participant.offerId);
    if (side) side.push(participant);
    else byOffer.set(participant.offerId, [participant]);
  }
  const rivalries: Rivalry[] = [];
  for (const card of cards) {
    const all = byOffer.get(card.offerId) ?? [];
    const callers = holdersFirst(all.filter((participant) => participant.role === "call"));
    const faders = holdersFirst(all.filter((participant) => participant.role === "fade"));
    if (!callers.length || !faders.length) continue;
    const callerPnlMicros = sumPnl(callers);
    const faderPnlMicros = sumPnl(faders);
    rivalries.push({
      offerId: card.offerId,
      groupId: card.groupId,
      quote: card.quote,
      subject: card.subject,
      callers,
      faders,
      callerPnlMicros,
      faderPnlMicros,
      leader: callerPnlMicros === faderPnlMicros ? "tied" : callerPnlMicros > faderPnlMicros ? "callers" : "faders",
      settled: all.every((participant) => participant.closed),
    });
  }
  return rivalries.sort((a, b) => {
    if (a.settled !== b.settled) return a.settled ? 1 : -1;
    const aStake = stakeOf(a);
    const bStake = stakeOf(b);
    if (aStake !== bStake) return aStake > bStake ? -1 : 1;
    return a.offerId < b.offerId ? -1 : a.offerId > b.offerId ? 1 : 0;
  });
}
