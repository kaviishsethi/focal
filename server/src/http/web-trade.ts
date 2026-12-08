// A signed-in member's call, fade or fold from /dashboard, with every guard the chat loop puts on the same words
// (bot/loop.ts takeCall, takeFade, fold and finishFold), in the same order, on the same storage:
//   - a posted card in a group the member is in, not expired or withdrawn
//   - one basket per member per card (the card, its fade, or one of its legs)
//   - focal's signer active on their wallet, not paused
//   - at least the basket's minimum; the amount named is the cap
//   - the claim and its single-use confirmation recorded together, then the executor, never retried when ambiguous
// Each web action is its own event (web:<uuid>), the way each chat message is. Nothing is posted in the group: the
// basket shows on the boards and the tracker's updates like any other.
//
// A manual buy (one spot token, one perp side, or one side of one event market, picked on /dashboard) has no card, so
// it gets one of its own under the member's private 1:1 scope (dmGroupId("imessage", member)): a belief in their words,
// an offer with that one leg and a message ID (never a postedAt) so tracking reads it. Nothing in a DM scope reaches a group's board,
// roast or recap, or any public page. The same guards then run as on a card, plus the one decideOffer puts on a card:
// no second perp on an asset, or a second side of an event market, while one is held or in flight (they would net).
import { randomUUID } from "node:crypto";
import {
  config, fadeBasket, isPricedSpot, keepOnly, quoteSpot, sizeBasket, spotPricesOf,
} from "../basket/index.ts";
import type { Basket, EventBelief, Horizon, Instrument, Leg, PriceBelief } from "../basket/index.ts";
import { claimWindow } from "../basket/claims.ts";
import { inWindow, isOpenEvent, quoteClaim } from "../basket/event.ts";
import { isEligiblePerp, marketMaxLeverage, quotePerp } from "../basket/perp.ts";
import { catalogWithFreshEvents } from "../bot/catalog.ts";
import type { CatalogProvider } from "../bot/catalog.ts";
import type { CloseOutcome, Executor, ExecutorOutcome } from "../bot/executor.ts";
import { groupApp, knownResolutions, readOpenPositions } from "../bot/group-state.ts";
import type { ChatMembers } from "../bot/members.ts";
import { decodeBasket, isFadeOffer, isVariant, parentOffer, variantId } from "../bot/storage.ts";
import type { BotStorage } from "../bot/storage.ts";
import { dmGroupId } from "../bot/transport.ts";
import { belowMinimumLine, boughtLine, lines, noLegLine, outcomeLine } from "../bot/voice.ts";
import { closeRef } from "../execution/close.ts";
import type { ExecutionStorage } from "../execution/storage.ts";
import type { SocialStorage } from "../social/index.ts";
import { signedMoney } from "../social/voice.ts";
import { basketSubject } from "../tracking/voice.ts";
import type { ChatIdentities } from "../wallets/identities.ts";
import type { WalletStorage } from "../wallets/storage.ts";

/** A refused web action: what the chat would have said, and an HTTP status for it. */
export class TradeRefusal extends Error {
  readonly status: 400 | 403 | 404 | 409 | 410;

  constructor(status: 400 | 403 | 404 | 409 | 410, message: string) {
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

/** One asset bought by hand from /dashboard: a spot token, a perp side (1x or higher isolated leverage), or a side of an event market (its marketId). */
export interface WebBuy {
  kind: "spot" | "perp" | "event";
  symbol: string;
  side: "buy" | "long" | "short" | "yes" | "no";
  amountMicros: bigint;
  /** Optional isolated perp leverage (whole number, default 1, capped by the market's maxLeverage). */
  leverage?: number;
}

/** The horizons an event belief can carry, shortest first: a manual event buy takes the first whose window holds it. */
const eventHorizons: readonly Horizon[] = ["today", "week", "weeks", "months"];

export function createWebTrade(deps: WebTradeDeps) {
  const { storage, members, identities, wallets, executor, catalog, social, execution, now = Date.now } = deps;
  const { db } = storage;

  /** Whether any of the member's chat identities has been seen in the group. */
  function inGroup(groupId: string, member: string, chatHandles: readonly string[]): boolean {
    const handles = [...new Set([member, ...chatHandles])];
    return db.prepare(`SELECT 1 FROM chat_members WHERE group_id = ? AND handle IN (${handles.map(() => "?").join(", ")}) LIMIT 1`)
      .get(groupId, ...handles) !== undefined;
  }

  /** A call or fade on a card; resolves to the opening confirmation and what focal would say. */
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
      const freshFade = await catalogWithFreshEvents(catalog, offered, at);
      const faded = fadeBasket(offered, freshFade.catalog, freshFade.now);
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
      const ticker = "ticker" in subject && subject.ticker ? ` ${subject.ticker.toLowerCase()}` : "";
      return { realizedPnlMicros, message: [`closed${ticker} (${signedMoney(realizedPnlMicros)}).`, ...said].join("\n") };
    }
    if (outcome.kind === "nothing_open") throw new TradeRefusal(409, lines.nothingToFold);
    throw new TradeRefusal(409, [...said, outcome.kind === "failed" ? lines.foldFailed : lines.foldUnsure].join("\n"));
  }

  /** Whether the member holds, or has in flight, a basket with a leg like this one: a second one would net against it. */
  function holdsLike(member: string, at: number, like: (leg: { kind: string; symbol?: string; marketId?: string }) => boolean): boolean {
    const open = readOpenPositions({ db, members, catalog: catalog.forTime(at), now: at, execution })
      .some((position) => position.handle === member && !position.settled && position.legs.some(like));
    if (open) return true;
    return db.prepare("SELECT o.basket FROM chat_calls c JOIN offers o ON o.id = c.offer_id WHERE c.handle = ? AND c.outcome IS NULL")
      .all(member).some((row) => decodeBasket(String(row.basket)).legs.some(like));
  }

  /** The one-leg basket a manual buy names, priced from the catalog now, under the member's private scope. */
  function manualBasket(member: string, { kind, symbol, side, leverage }: Omit<WebBuy, "amountMicros">, at: number): Basket {
    if (kind !== "perp" && leverage !== undefined && leverage !== 1) {
      throw new TradeRefusal(400, "leverage only applies to perps.");
    }
    const market = catalog.forTime(at);
    if (at - market.asOf > config.maxCatalogAgeMs) throw new TradeRefusal(409, "prices are stale right now. try again in a minute.");
    const groupId = dmGroupId("imessage", member);
    const base = { id: randomUUID(), groupId, memberId: member, messageIds: [`web:${randomUUID()}`], confidence: "medium" as const, tell: null, at };
    const wanted = symbol.trim().toUpperCase();
    const priced = (legs: Leg[], belief: PriceBelief | EventBelief, instrument: Instrument | null): Basket =>
      ({ belief, instrument, offeredAt: at, legs });

    if (kind === "spot") {
      if (side !== "buy") throw new TradeRefusal(400, "a spot token can only be bought.");
      const spot = (market.spots ?? []).find((candidate) => candidate.symbol.toUpperCase() === wanted);
      if (!spot || !spot.mint || !isPricedSpot(spot)) throw new TradeRefusal(404, `no price on ${symbol.toLowerCase()} right now.`);
      const ticker = spot.symbol.toLowerCase();
      return priced([quoteSpot(spot)], {
        ...base, kind: "price", quote: `buy ${ticker}`, horizon: "unspecified", subject: ticker, ticker: spot.symbol,
        assetClass: "crypto", direction: "up",
      }, { symbol: spot.symbol, name: spot.name, assetClass: "crypto" });
    }

    if (kind === "perp") {
      if (side !== "long" && side !== "short") throw new TradeRefusal(400, "a perp is long or short.");
      const perp = market.perps.find((candidate) => candidate.symbol.toUpperCase() === wanted);
      if (!perp || !isEligiblePerp(perp)) throw new TradeRefusal(404, `${symbol.toLowerCase()} isn't trading right now.`);
      const ticker = perp.symbol.toLowerCase();
      if (holdsLike(member, at, (leg) => leg.kind === "perp" && leg.symbol === perp.symbol)) {
        throw new TradeRefusal(409, `you already hold ${ticker}. close it first.`);
      }
      const lev = leverage ?? config.perp.leverage;
      const maxLev = marketMaxLeverage(perp);
      if (!Number.isInteger(lev) || lev < 1 || lev > maxLev) {
        throw new TradeRefusal(400, `${ticker} supports up to ${maxLev}x leverage.`);
      }
      const direction = side === "long" ? "up" : "down";
      const leg = quotePerp(perp, direction, lev);
      if (!leg) throw new TradeRefusal(409, `${ticker} isn't trading right now.`);
      const instrument = market.instruments.find((candidate) => candidate.symbol === perp.symbol)
        ?? { symbol: perp.symbol, name: null, assetClass: "crypto" as const };
      return priced([leg], {
        ...base, kind: "price", quote: lev > 1 ? `${side} ${ticker} ${lev}x` : `${side} ${ticker}`, horizon: "unspecified",
        subject: instrument.name?.toLowerCase() ?? ticker, ticker: perp.symbol, assetClass: instrument.assetClass, direction,
      }, instrument);
    }

    if (side !== "yes" && side !== "no") throw new TradeRefusal(400, "an event market is yes or no.");
    const event = market.events.find((candidate) => candidate.marketId === symbol.trim());
    if (!event || !isOpenEvent(event, at) || event.buyYesPriceUsd === null || event.buyNoPriceUsd === null) {
      throw new TradeRefusal(404, "that market isn't open right now.");
    }
    if (holdsLike(member, at, (leg) => leg.kind === "event" && leg.marketId === event.marketId)) {
      throw new TradeRefusal(409, "you already hold that market. close it first.");
    }
    const leg = quoteClaim(event, side);
    if (!leg) throw new TradeRefusal(409, `${side} is priced outside what i'll buy on that one.`);
    const belief = (horizon: Horizon): EventBelief => ({
      ...base, kind: "event", quote: `${side} on ${event.title.toLowerCase()}`, horizon, claim: event.title, stance: side, topics: [],
    });
    // Execution requotes an event leg inside its belief's window, so the belief's horizon must hold the market's close.
    const horizon = eventHorizons.find((candidate) => inWindow(event, claimWindow(belief(candidate)), at));
    if (!horizon) throw new TradeRefusal(409, "that market closes outside the windows i trade.");
    return priced([leg], belief(horizon), null);
  }

  /** A manual buy from /dashboard: priced, sized and claimed as a call on its own private card, then executed once. */
  async function buy(member: string, input: WebBuy): Promise<{ positionId: string; message: string; ambiguous: boolean }> {
    const wallet = wallets.member(member);
    if (!wallet || wallet.signer !== "active") throw new TradeRefusal(409, lines.setup);
    if (wallet.paused) throw new TradeRefusal(409, lines.paused);
    const at = now();
    const basket = manualBasket(member, input, at);
    const { amountMicros } = input;
    const sized = sizeBasket(basket, amountMicros);
    if (sized.kind === "below_minimum") throw new TradeRefusal(409, belowMinimumLine(amountMicros, sized.minimumMicros, "invest"));

    // Its own card under the member's private scope, read and posted, so tracking and the dashboard read it like any other.
    const { groupId } = basket.belief;
    const offerId = randomUUID();
    const messageId = basket.belief.messageIds[0]!;
    storage.addBelief(basket.belief, at);
    storage.reserveOffer(offerId, basket);
    storage.recordRead(groupId, "imessage", 0);
    // Its message, but no postedAt: it's never the DM's newest card, so an unthreaded "in" there never lands on it.
    db.prepare("UPDATE offers SET messageId = ? WHERE id = ?").run(messageId, offerId);

    const eventId = `web:${randomUUID()}`;
    const claimed = members.claimCall(eventId, offerId, member, at, () =>
      wallets.recordConfirmation({ handle: member, kind: "basket", ref: offerId, amountMicros, eventId, at }).id);
    if (claimed === "seen" || claimed === "already_in") {
      storage.withdrawOffer(offerId);
      throw new TradeRefusal(409, lines.alreadyIn);
    }
    const outcome = await executor.callBasket({
      groupId, offerId, handle: member, amountMicros, confirmationId: claimed.confirmationId, resumed: false,
    }).catch((): ExecutorOutcome => ({ kind: "ambiguous" }));
    members.finishCall(eventId, outcome.kind);
    const said = outcome.lines?.length ? outcome.lines.join("\n") : undefined;
    const message = outcome.kind === "done"
      ? (outcome.bought ? boughtLine(outcome.bought, amountMicros) : said) ?? "in."
      : said ?? outcomeLine(outcome, amountMicros) ?? "that didn't go in.";
    if (outcome.kind !== "done" && outcome.kind !== "ambiguous") {
      // Nothing went in: the private card is withdrawn, so it never shows as one to call.
      storage.withdrawOffer(offerId);
      throw new TradeRefusal(409, message);
    }
    storage.markCalled(offerId);
    return { positionId: String(claimed.confirmationId), message, ambiguous: outcome.kind === "ambiguous" };
  }

  return { act, fold, buy };
}

export type WebTrade = ReturnType<typeof createWebTrade>;
