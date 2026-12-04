// From a take's words to its offer, the same for every source. The model reads (beliefs, and how an event
// belief relates to candidate markets); code decides everything after: the basket, its sizes and sides, a
// thesis when one message said several things, and the payoff.
//
// The chat loop runs prepareOffers then decideTakes on what it read from a group's window; TakeIntakeService
// runs them on one take from anywhere else (the web, X). Intake decides only: it never reserves an offer,
// posts a card or buys.
import {
  combineThesis, decideOffer, eventBlock, marksOf, minimumOf, payoff, previewAmount, renderOffer, retrieveMarkets,
  sizeBasket,
} from "../basket/index.ts";
import type { Belief, OfferDecision, PastOffer } from "../basket/index.ts";
import type { CatalogProvider, PreparedOffer, ReadMarkets } from "../bot/catalog.ts";
import type { ReceiptService } from "../receipts/index.ts";
import type { ChatWindow } from "../reader/types.ts";
import type { TakeEvaluation, TakeOffer, TakeOrigin } from "./types.ts";

export interface OfferDeps {
  catalog: CatalogProvider;
  readMarkets: ReadMarkets;
  /** A member's offers across groups (BotStorage.history); a source with no record of them passes none. */
  history: (memberId: string) => readonly PastOffer[];
  warn?: (message: string, context: Record<string, string>) => void;
}

/**
 * Each belief ready to decide: its markets fetched and, for an event belief, read by the model. An event belief
 * already blocked (the daily cap, stale prices) is decided as that without a model call. A belief whose read
 * failed is left out.
 */
export async function prepareOffers(beliefs: readonly Belief[], deps: OfferDeps, now: number): Promise<Map<string, PreparedOffer>> {
  const { catalog, readMarkets, history } = deps;
  const current = catalog.forTime(now);
  const prepared = new Map<string, PreparedOffer>();
  for (const belief of beliefs) {
    const blocked = belief.kind === "event" ? eventBlock(belief, history(belief.memberId), current, now) : null;
    if (blocked) {
      prepared.set(belief.id, () => ({ kind: "none", reason: blocked }));
      continue;
    }
    try {
      if (catalog.prepareBelief) {
        prepared.set(belief.id, await catalog.prepareBelief(belief, readMarkets));
        continue;
      }
      const markets = belief.kind === "event" ? retrieveMarkets(belief, current.events, now) : [];
      const relations = markets.length && belief.kind === "event" ? await readMarkets(belief, markets, now) : [];
      prepared.set(belief.id, (past) => decideOffer(belief, past, current, now, relations));
    } catch {
      deps.warn?.("market read failed", { groupId: belief.groupId, beliefId: belief.id });
    }
  }
  return prepared;
}

/**
 * Each prepared belief decided at `at`, and one offer per message: the beliefs one member said in one message that
 * each got a basket go on one card, a thesis (combineThesis), the first said its primary. No awaits, so a caller
 * that reserves the offer right after sees the same history it was decided on.
 */
export function decideTakes(
  beliefs: readonly Belief[], prepared: ReadonlyMap<string, PreparedOffer>, deps: Pick<OfferDeps, "catalog" | "history">,
  at: number,
): { decided: Map<string, OfferDecision>; offers: TakeOffer[] } {
  const decided = new Map<string, OfferDecision>();
  const byMessage = new Map<string, Extract<OfferDecision, { kind: "offer" }>[]>();
  for (const belief of beliefs) {
    const decide = prepared.get(belief.id);
    if (!decide) continue;
    const decision = decide(deps.history(belief.memberId), at);
    decided.set(belief.id, decision);
    if (decision.kind !== "offer") continue;
    const key = `${belief.memberId}\u0000${belief.messageIds[0] ?? belief.id}`;
    byMessage.set(key, [...byMessage.get(key) ?? [], decision]);
  }
  const offers = [...byMessage.values()].map((decisions): TakeOffer => {
    const basket = combineThesis(decisions.map(({ basket }) => basket))!;
    const [first] = decisions as [(typeof decisions)[number]];
    if (!basket.also) return { beliefs: [basket.belief], basket, text: first.text };
    const marks = marksOf(deps.catalog.forTime(at));
    return { beliefs: [basket.belief, ...basket.also.map(({ belief }) => belief)], basket, text: renderOffer(basket, marks) };
  });
  return { decided, offers };
}

export interface IntakeDeps extends OfferDeps {
  readBeliefs: (window: ChatWindow, now: number) => Promise<Belief[]>;
  /** Stamps each belief's receipt, as the chat does; never awaited, a failure is only warned. */
  receipts?: Pick<ReceiptService, "stamp">;
  now?: () => number;
}

/** One take from any source, read and decided: its beliefs, its offer with the payoff a card previews, or why none. */
export class TakeIntakeService {
  private readonly deps: IntakeDeps;

  constructor(deps: IntakeDeps) {
    this.deps = deps;
  }

  async evaluate(text: string, origin: TakeOrigin): Promise<TakeEvaluation> {
    const { deps } = this;
    const now = deps.now?.() ?? Date.now();
    const messageId = origin.externalId ?? `${origin.source}:${origin.at}`;
    const window: ChatWindow = {
      groupId: origin.groupId ?? `${origin.source}:${origin.externalId ?? origin.authorHandle}`,
      messages: [{ messageId, memberId: origin.authorHandle, memberName: origin.authorName, text, at: origin.at }],
    };
    const beliefs = (await deps.readBeliefs(window, now)).filter((belief) => belief.messageIds[0] === messageId);
    for (const belief of beliefs) {
      void deps.receipts?.stamp(belief).catch(() => deps.warn?.("belief receipt failed", { groupId: belief.groupId, beliefId: belief.id }));
    }
    const prepared = await prepareOffers(beliefs, deps, now);
    const at = deps.now?.() ?? Date.now();
    const { decided, offers } = decideTakes(beliefs, prepared, deps, at);
    const [offer] = offers;
    if (!offer) {
      const first = beliefs.map((belief) => decided.get(belief.id)).find((decision) => decision !== undefined);
      const reason = !beliefs.length ? "no_take" : first?.kind === "none" ? first.reason : "no_market";
      return { origin, text, beliefs, offer: null, reason };
    }
    const minimumMicros = minimumOf(offer.basket);
    const previewMicros = previewAmount(minimumMicros);
    const sized = sizeBasket(offer.basket, previewMicros);
    if (sized.kind !== "sized") throw new RangeError("A preview is at or above the basket's minimum");
    return {
      origin, text, beliefs,
      offer: { ...offer, minimumMicros, previewMicros, payoff: payoff(sized.basket, marksOf(deps.catalog.forTime(at))) },
      reason: null,
    };
  }
}
