// A thesis basket: up to three beliefs said in one message ("btc rips and the fed cuts in dec"), each
// backed by its own legs, offered as one card. Code alone combines them: each belief is decided on its
// own (decideOffer), and the offers that agree go on one basket. The first is the basket's primary
// belief; each later one is a part in `also`, and its legs name it by beliefId.
//
// Parts never overlap: a later belief on an asset or an event market an earlier part already backs
// (the same symbol either way, or the same event) is left out, so a thesis never holds two positions
// that net against each other, and Phoenix gets one isolated child per perp.
import type { Basket, Belief, Leg, ThesisPart } from "./types.ts";

export const maxThesisParts = 3;

/** Every belief on the basket, primary first, with its instrument. */
export function partsOf(basket: Basket): ThesisPart[] {
  return [{ belief: basket.belief, instrument: basket.instrument }, ...basket.also ?? []];
}

/** The part a leg backs: its beliefId's, or the primary for a leg with none (or the primary's own id). */
export function partOf(basket: Basket, leg: Leg): ThesisPart {
  if (leg.beliefId === undefined || leg.beliefId === basket.belief.id) return { belief: basket.belief, instrument: basket.instrument };
  const part = basket.also?.find(({ belief }) => belief.id === leg.beliefId);
  if (!part) throw new RangeError("A leg names a belief its basket doesn't hold");
  return part;
}

/** The basket's legs grouped by the part they back, in leg order, primary first. Parts with no legs are left out. */
export function legsByPart(basket: Basket): Leg[][] {
  const groups = new Map<string, Leg[]>();
  for (const leg of basket.legs) {
    const id = partOf(basket, leg).belief.id;
    groups.set(id, [...groups.get(id) ?? [], leg]);
  }
  return [...groups.values()];
}

/** What a part trades on: its perp and spot symbols and its event markets. */
function footprint(basket: Basket): Set<string> {
  const keys = new Set<string>();
  if (basket.instrument) keys.add(`symbol:${basket.instrument.symbol}`);
  for (const leg of basket.legs) keys.add(leg.kind === "event" ? `event:${leg.eventId}` : `symbol:${leg.symbol}`);
  return keys;
}

const tagged = (legs: readonly Leg[], belief: Belief): Leg[] => legs.map((leg) => ({ ...leg, beliefId: belief.id }));

/**
 * One basket from single-belief baskets decided for one message, in the order given: the first is the primary;
 * each later one that overlaps none before it joins as a part, up to maxThesisParts. Undefined for none.
 */
export function combineThesis(offers: readonly Basket[]): Basket | undefined {
  const [primary, ...rest] = offers;
  if (!primary) return undefined;
  const taken = footprint(primary);
  const also: ThesisPart[] = [];
  const legs: Leg[] = [...primary.legs];
  for (const offer of rest) {
    if (also.length + 1 >= maxThesisParts) break;
    const keys = footprint(offer);
    if ([...keys].some((key) => taken.has(key))) continue;
    for (const key of keys) taken.add(key);
    also.push({ belief: offer.belief, instrument: offer.instrument });
    legs.push(...tagged(offer.legs, offer.belief));
  }
  return also.length ? { ...primary, legs, also } : primary;
}

/**
 * The basket with only its legs of one kind ("call 20 perp", "drop event"). "perp" keeps every position leg, a spot buy
 * as well as a Phoenix perp, since a card's kicker is always its event. A part left with no legs leaves the basket;
 * when that's the primary, the first part that still has legs becomes the primary. Undefined when no leg of that kind
 * is on it.
 */
export function keepOnly(basket: Basket, kind: Leg["kind"]): Basket | undefined {
  const legs = basket.legs.filter((leg) => leg.kind === kind || (kind === "perp" && leg.kind === "spot"));
  if (!legs.length) return undefined;
  if (legs.length === basket.legs.length) return basket;
  const held = new Set(legs.map((leg) => partOf(basket, leg).belief.id));
  const [primary, ...rest] = partsOf(basket).filter(({ belief }) => held.has(belief.id)) as [ThesisPart, ...ThesisPart[]];
  // The new primary's legs drop their beliefId: absent means the primary.
  const relabel = (leg: Leg): Leg => {
    const id = partOf(basket, leg).belief.id;
    const copy = { ...leg };
    if (id === primary.belief.id) delete copy.beliefId;
    else copy.beliefId = id;
    return copy;
  };
  const { also: _also, ...base } = basket;
  return { ...base, ...primary, legs: legs.map(relabel), ...rest.length ? { also: rest } : {} };
}
