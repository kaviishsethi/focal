// A signed-in member's call, fade or fold from /dashboard, with every guard the chat loop puts on the same words
// (bot/loop.ts takeCall, takeFade, fold and finishFold), in the same order, on the same storage:
//   - a posted card in a group the member is in, not expired or withdrawn
//   - one basket per member per card (the card, its fade, or one of its legs)
//   - Bluff's signer active on their wallet, not paused
//   - at least the basket's minimum; the amount named is the cap
//   - the claim and its single-use confirmation recorded together, then the executor, never retried when ambiguous
// Each web action is its own event (web:<uuid>), the way each chat message is. Nothing is posted in the group: the
// basket shows on the boards and the tracker's updates like any other.
import { randomUUID } from "node:crypto";
import { config, fadeBasket, keepOnly, sizeBasket, spotPricesOf } from "../basket/index.ts";
import type { CatalogProvider } from "../bot/catalog.ts";
import type { CloseOutcome, Executor, ExecutorOutcome } from "../bot/executor.ts";
import { groupApp, knownResolutions, readOpenPositions } from "../bot/group-state.ts";
import type { ChatMembers } from "../bot/members.ts";
import { isFadeOffer, isVariant, parentOffer, variantId } from "../bot/storage.ts";
import type { BotStorage } from "../bot/storage.ts";
import { belowMinimumLine, boughtLine, foldLine, lines, noLegLine, outcomeLine } from "../bot/voice.ts";
import { closeRef } from "../execution/close.ts";
import type { ExecutionStorage } from "../execution/storage.ts";
import type { SocialStorage } from "../social/index.ts";
import { basketSubject } from "../tracking/voice.ts";
import type { ChatIdentities } from "../wallets/identities.ts";
import type { WalletStorage } from "../wallets/storage.ts";

/** A refused web action: what the chat would have said, and an HTTP status for it. */
export class TradeRefusal extends Error {
  readonly status: 403 | 404 | 409 | 410;

  constructor(status: 403 | 404 | 409 | 410, message: string) {
    super(message);
    this.name = "TradeRefusal";
    this.status = status;
  }
}

export interface WebTradeDeps {
  storage: BotStorage;
  members: ChatMembers;
  identities: Pick<ChatIdentities, "member">;
  wallets: Pick<WalletStorage, "member" | "recordConfirmation">;
  executor: Executor;
  catalog: CatalogProvider;
  social?: SocialStorage;
  execution?: Pick<ExecutionStorage, "openPositions" | "run" | "steps" | "closedPositions">;
  now?: () => number;
}

export interface WebAction {
  offerId: string;
  side: "call" | "fade";
  amountMicros: bigint;
  /** Drop one kind of a two-leg card's legs (a call only): "event" keeps the perps. */
  dropLeg?: "perp" | "event";
}

export function createWebTrade(deps: WebTradeDeps) {
  const { storage, members, identities, wallets, executor, catalog, social, execution, now = Date.now } = deps;
  const { db } = storage;

  /** Whether any of the member's chat identities has been seen in the group. */
  function inGroup(groupId: string, member: string, chatHandles: readonly string[]): boolean {
    const handles = [...new Set([member, ...chatHandles])];
    return db.prepare(`SELECT 1 FROM chat_members WHERE group_id = ? AND handle IN (${handles.map(() => "?").join(", ")}) LIMIT 1`)
      .get(groupId, ...handles) !== undefined;
  }

  /** A call or fade on a card; resolves to the opening confirmation and what Bluff would say. */
  async function act(member: string, chatHandles: readonly string[], { offerId, side, amountMicros, dropLeg }: WebAction) {
    const row = db.prepare("SELECT groupId, offeredAt, messageId FROM offers WHERE id = ? AND instr(id, ':') = 0").get(offerId);
    if (!row || row.messageId === null) throw new TradeRefusal(404, "no such card.");
    const groupId = String(row.groupId);
    const card = { offerId, offeredAt: Number(row.offeredAt), messageId: String(row.messageId) };
    if (!inGroup(groupId, member, chatHandles)) throw new TradeRefusal(403, "that card's in a chat you're not in.");
    const at = now();
    if (at - card.offeredAt >= config.offerLifetimeMs || storage.offerStatus(offerId) === "ignored") throw new TradeRefusal(410, lines.gone);
    const related = storage.relatedOffers(offerId);
    if (members.holdsAny(related, member)) throw new TradeRefusal(409, lines.alreadyIn);
    const offered = storage.basket(offerId);
    if (!offered) throw new TradeRefusal(404, "no such card.");
    const wallet = wallets.member(member);
    if (!wallet || wallet.signer !== "active") throw new TradeRefusal(409, lines.setup);
    if (wallet.paused) throw new TradeRefusal(409, lines.paused);

    let basket = offered;
    if (side === "fade") {
      if (!social) throw new TradeRefusal(409, lines.cantFade);
      if (dropLeg) throw new TradeRefusal(409, "a fade takes the whole card.");
      const faded = fadeBasket(offered, catalog.forTime(at), at);
      if (faded.kind !== "basket") throw new TradeRefusal(409, lines.cantFade);
      basket = faded.basket;
    } else if (dropLeg) {
      const keep = dropLeg === "perp" ? "event" : "perp";
      const kept = keepOnly(offered, keep);
      if (!kept) throw new TradeRefusal(409, noLegLine(keep));
      basket = kept;
    }
    const sized = sizeBasket(basket, amountMicros);
    if (sized.kind === "below_minimum") throw new TradeRefusal(409, belowMinimumLine(amountMicros, sized.minimumMicros));

    const called = side === "fade" ? variantId("fade", randomUUID()) : basket === offered ? offerId : variantId("leg", randomUUID());
    if (called !== offerId) storage.reserveVariant(called, card, member, basket);
    const eventId = `web:${randomUUID()}`;
    const claimed = members.claimCall(eventId, called, member, at, () => {
      const { id } = wallets.recordConfirmation({ handle: member, kind: "basket", ref: called, amountMicros, eventId, at });
      if (side === "fade") social!.recordFade({ offerId, groupId, handle: member, confirmationId: id, amountMicros, at });
      return id;
    }, related);
    if (claimed === "seen" || claimed === "already_in") throw new TradeRefusal(409, lines.alreadyIn);
    const outcome = await executor.callBasket({
      groupId, offerId: called, handle: member, amountMicros, confirmationId: claimed.confirmationId, resumed: false,
    }).catch((): ExecutorOutcome => ({ kind: "ambiguous" }));
    members.finishCall(eventId, outcome.kind);
    if (outcome.kind === "done" || outcome.kind === "ambiguous") {
      storage.markCalled(called);
      const parent = isVariant(called) && !isFadeOffer(called) ? parentOffer(db, called) : undefined;
      if (parent) storage.markCalled(parent);
      const app = groupApp(db, groupId);
      const author = (app && identities.member(app, offered.belief.memberId)) || offered.belief.memberId;
      if (side === "call" && social && author === member) social.markBeliefCalled(offered.belief.id);
    }
    const said = outcome.lines?.length ? outcome.lines.join("\n") : undefined;
    const message = outcome.kind === "done"
      ? (outcome.bought ? boughtLine(outcome.bought, amountMicros) : said) ?? "in."
      : said ?? outcomeLine(outcome, amountMicros) ?? "that didn't go in.";
    if (outcome.kind !== "done" && outcome.kind !== "ambiguous") throw new TradeRefusal(409, message);
    return { positionId: String(claimed.confirmationId), message, ambiguous: outcome.kind === "ambiguous" };
  }

  /** Folds one of the member's open baskets, by its opening confirmation. */
  async function fold(member: string, positionId: string) {
    if (!executor.closeBasket) throw new TradeRefusal(409, lines.nothingToFold);
    const at = now();
    const position = readOpenPositions({ db, members, catalog: catalog.forTime(at), now: at, execution })
      .find((candidate) => candidate.handle === member && String(candidate.confirmationId) === positionId);
    if (!position) throw new TradeRefusal(404, lines.nothingToFold);
    if (position.settled) throw new TradeRefusal(409, "that one already settled.");
    const groupId = position.basket.belief.groupId;
    const ref = closeRef(position.confirmationId);
    const eventId = `web:${randomUUID()}`;
    const claimed = members.claimCall(eventId, ref, member, at, () =>
      wallets.recordConfirmation({ handle: member, kind: "basket", ref, amountMicros: 1n, eventId, at }).id, []);
    if (claimed === "seen" || claimed === "already_in") throw new TradeRefusal(409, lines.nothingToFold);

    const market = catalog.forTime(at);
    const markPrices = new Map(market.perps.flatMap((perp) => (perp.mark !== null && perp.mark > 0n ? [[perp.symbol, perp.mark] as const] : [])));
    const resolved = knownResolutions(db);
    const eventPrices = new Map<string, { bidMicros: bigint; resolved?: "yes" | "no" }>();
    for (const leg of position.basket.legs) {
      if (leg.kind !== "event") continue;
      const result = resolved.get(leg.marketId);
      const quoted = market.events.find((candidate) => candidate.marketId === leg.marketId);
      const bid = quoted ? (leg.outcome === "yes" ? quoted.sellYesPriceUsd : quoted.sellNoPriceUsd) : null;
      if (result) eventPrices.set(leg.marketId, { bidMicros: 0n, resolved: result });
      else if (bid !== null && bid > 0n) eventPrices.set(leg.marketId, { bidMicros: bid });
    }
    const outcome = await executor.closeBasket({
      groupId, offerId: position.offerId, confirmationId: claimed.confirmationId, openConfirmationId: position.confirmationId,
      handle: member, markPrices, eventPrices, spotPrices: spotPricesOf(market),
    }).catch((): CloseOutcome => ({ kind: "ambiguous" }));
    members.finishCall(eventId, outcome.kind === "nothing_open" ? "failed" : outcome.kind);
    const said = outcome.lines ?? [];
    if (outcome.kind === "done") {
      const subject = basketSubject(position.basket);
      const realizedPnlMicros = outcome.realizedPnlMicros ?? 0n;
      return { realizedPnlMicros, message: [foldLine("ticker" in subject ? subject.ticker : undefined, realizedPnlMicros), ...said].join("\n") };
    }
    if (outcome.kind === "nothing_open") throw new TradeRefusal(409, lines.nothingToFold);
    throw new TradeRefusal(409, [...said, outcome.kind === "failed" ? lines.foldFailed : lines.foldUnsure].join("\n"));
  }

  return { act, fold };
}

export type WebTrade = ReturnType<typeof createWebTrade>;
