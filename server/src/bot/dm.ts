// A member's 1:1 chat with focal: their own investing line. What's here is what a DM decides differently from a group;
// the loop (loop.ts) does the rest with the group's own call, fold and setup paths.
//
// The daily cap. A group's cap (config.dailyCap) keeps focal from flooding a group with cards. In a DM the member is
// asking focal to price their takes, so a DM has its own, larger cap, and neither kind of chat's offers count toward
// the other's: a DM never uses up a member's cards in their groups, or a group's in their DM. Repeats are unchanged
// across both, because a member has one wallet and an opposite leg on the same asset would net against theirs.
//
// The portfolio. A DM's take is priced by a PortfolioBuilder. Building is async (the reader, market reads); deciding
// is not, so the loop decides on the history at that moment and reserves the offer with no await in between, as a
// group's card is. Without one, the group's own pipeline builds it (beliefPortfolio).
import { config, formatMoney, formatPrice, isPricedSpot, marksOf, minimumOf, offerKeys, partsOf, previewAmount, previewLine } from "../basket/index.ts";
import type { Basket, Belief, Catalog, Leg, NoOfferReason, PastOffer } from "../basket/index.ts";
import { cleanChatText } from "../basket/render.ts";
import { availability, buildPortfolioFromBelief, buildShortlist, isPortfolioPrompt, matchThemes, namedIn, portfolioMinimum, sizePortfolio } from "../portfolio/index.ts";
import type { PortfolioProposal } from "../portfolio/index.ts";
import type { BeliefClient } from "../reader/reader.ts";
import type { ChatWindow } from "../reader/types.ts";
import { decideTakes, prepareOffers } from "../sources/intake.ts";
import type { OfferDeps } from "../sources/intake.ts";
import type { TakeOffer } from "../sources/types.ts";
import { displayTicker } from "./lookup.ts";
import { isDmGroup } from "./transport.ts";

export const dmConfig = {
  /** Cards a member can be offered in their DM in config.dailyWindowMs. */
  dailyCap: 25,
} as const;

/**
 * An offer as decideOffer reads it, moved out of the daily window without changing whether it's a repeat: one still
 * active (open, not expired) reads as called, which is active at any age, and every other one is already past it.
 */
function uncapped(offer: PastOffer, now: number): PastOffer {
  const active = offer.status === "called" || (offer.status === "open" && now - offer.offeredAt < config.offerLifetimeMs);
  return {
    keys: offer.keys,
    status: active ? "called" : offer.status,
    offeredAt: Math.min(offer.offeredAt, now - config.dailyWindowMs - 60_000),
  };
}

/**
 * The history a take in a DM (`dm`) or a group is decided on: the other kind of chat's offers never count toward this
 * one's cap, and a DM's own count only once it reaches dmConfig.dailyCap. Every offer still counts for repeats.
 */
export function cappedHistory(history: readonly (PastOffer & { groupId: string })[], dm: boolean, now: number): PastOffer[] {
  const own = history.filter((offer) => isDmGroup(offer.groupId) === dm);
  const capped = dm && own.filter((offer) => offer.offeredAt > now - config.dailyWindowMs).length >= dmConfig.dailyCap;
  return history.map((offer) => {
    const { groupId, ...past } = offer;
    return isDmGroup(groupId) === dm && (!dm || capped) ? past : uncapped(past, now);
  });
}

/** What a PortfolioBuilder is asked to price: one DM message, said to focal. */
export interface PortfolioRequest {
  /** The member's message last, after a few of their DM's messages before it. `window.groupId` is the DM's scope. */
  window: ChatWindow;
  /** The message to build from: only beliefs read from it count. */
  messageId: string;
  /** Who said it, as the chat identifies them (their handle). */
  memberId: string;
  now: number;
  /** The member's offer history as the DM's cap reads it (cappedHistory), read fresh on each call. */
  history: (memberId: string) => readonly PastOffer[];
  /** When the conversational router already classified this take as a multi-asset theme/portfolio, skip regex gating. */
  forcePortfolio?: boolean;
}

/** A built portfolio, read and ready to decide. */
export interface PortfolioPlan {
  /** Every belief read from the message, each a receipt whatever's decided. */
  beliefs: readonly Belief[];
  /**
   * The offer on the request's history as it is now, or why there's none. Synchronous: the loop reserves what it
   * returns before anything else runs, so two takes can't be offered the same position.
   */
  decide(at: number): { offer: TakeOffer | null; reason: NoOfferReason | null; reply?: string };
}

export type PortfolioBuilder = (request: PortfolioRequest) => Promise<PortfolioPlan>;

/**
 * The DM portfolio builder: broad investing beliefs ("AI infra + Solana DeFi, no TSLA") go through the researched
 * Solana portfolio engine (spot + 1x perps + prediction markets) with plain-English reasoning and left-out items;
 * single-asset takes fall back cleanly to focal's standard belief pipeline (beliefPortfolio).
 */
const pct = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`;

function dmHoldingLine(holding: PortfolioProposal["holdings"][number], catalog: Catalog): string {
  const share = pct(holding.targetBps);
  if (holding.venueKind === "event") {
    const leg = holding.leg?.kind === "event" ? holding.leg : null;
    const cents = leg ? `${(leg.averagePrice + 5_000n) / 10_000n}¢` : null;
    return `${share} ${holding.side} · ${holding.name.toLowerCase()}${cents ? ` (${cents})` : ""}`;
  }
  const ticker = displayTicker(holding.symbol);
  if (holding.venueKind === "spot") {
    const spot = catalog.spots?.find((s) => s.symbol === holding.symbol);
    const price = spot?.priceMicros ? ` · ${formatPrice(spot.priceMicros)}` : "";
    return `${share} ${ticker}${price}`;
  }
  const perp = catalog.perps.find((p) => p.symbol === holding.symbol);
  const price = perp?.mark ? ` · ${formatPrice(perp.mark)}` : "";
  const sidePrefix = holding.side === "short" ? "short " : "";
  return `${share} ${sidePrefix}${ticker}${price}`;
}

function dmSingleLegLine(leg: Leg): string {
  if (leg.kind === "perp") {
    const ticker = displayTicker(leg.symbol).toLowerCase();
    const lev = leg.leverage > 1 ? `${leg.leverage}x ` : "";
    return `${lev}${leg.side} ${ticker} · ${formatPrice(leg.mark)}`;
  }
  if (leg.kind === "spot") {
    const ticker = displayTicker(leg.symbol).toLowerCase();
    return `${ticker} · ${formatPrice(leg.entryPriceMicros)}`;
  }
  const cents = (leg.averagePrice + 5_000n) / 10_000n;
  return `${leg.outcome} ${cents}¢ · ${cleanChatText(leg.description)}`;
}

/** Clean, jargon-free DM single-asset card: lowercase headline, clean ticker/price, min and payoff preview. */
export function formatDmSingleCard(basket: Basket, amountMicros: bigint, catalog: Catalog): string[] {
  const headline = cleanChatText(basket.belief.quote).replace(/\.+$/, "").trim() || basket.belief.quote.toLowerCase();
  const minimum = minimumOf(basket);
  return [
    headline,
    "",
    ...basket.legs.map(dmSingleLegLine),
    "",
    `min ${formatMoney(minimum)}`,
    previewLine(basket, amountMicros, marksOf(catalog)),
  ];
}

/** Clean, scannable iMessage/Telegram DM portfolio card: title, spaced holdings with live prices, and cue. */
export function formatDmPortfolioCard(proposal: PortfolioProposal, amountMicros: bigint, catalog: Catalog): string[] {
  const out: string[] = [
    proposal.holdings.length
      ? `${proposal.name.toLowerCase()} · ${proposal.holdings.length} ${proposal.holdings.length === 1 ? "holding" : "holdings"}`
      : proposal.name.toLowerCase(),
    "",
    ...proposal.holdings.map((holding) => dmHoldingLine(holding, catalog)),
  ];
  const excluded = proposal.leftOut.filter(({ reason }) => reason === "excluded by your rule").slice(0, 3);
  if (excluded.length) {
    out.push("", `left out: ${excluded.map(({ ticker }) => ticker).join(", ")} (excluded)`);
  }
  if (proposal.unresolvedExclusions?.length) {
    out.push(`couldn't match ${proposal.unresolvedExclusions.join(", ")} to an asset.`);
  }
  if (proposal.shortfall) out.push(proposal.shortfall.toLowerCase());
  const minimum = portfolioMinimum(proposal);
  if (proposal.basket && minimum !== null) {
    out.push("");
    const hasEvent = proposal.holdings.some(({ venueKind }) => venueKind === "event");
    if (hasEvent && amountMicros >= minimum) {
      const sized = sizePortfolio(proposal, amountMicros);
      if (sized.basket?.kind === "sized") out.push(previewLine(proposal.basket, sized.basketMicros, marksOf(catalog)));
    }
    out.push(`min ${formatMoney(minimum)}`);
  }
  return out;
}

export function dmPortfolioBuilder(
  deps: Omit<OfferDeps, "history"> & {
    readBeliefs: (window: ChatWindow, now: number) => Promise<Belief[]>;
    portfolioClient?: BeliefClient | null;
    logger?: Pick<Console, "warn">;
  },
): PortfolioBuilder {
  const fallback = beliefPortfolio(deps);
  return async (request) => {
    const { window, messageId, memberId, now, history } = request;
    const message = window.messages.find((item) => item.messageId === messageId) ?? window.messages[window.messages.length - 1];
    const text = message?.text.trim() ?? "";
    const current = deps.catalog.forTime(now);
    const buildThemePlan = async (): Promise<PortfolioPlan | undefined> => {
      const proposal = await buildPortfolioFromBelief({
        text,
        catalog: current,
        openai: deps.portfolioClient ?? null,
        now,
        preferSpot: true,
        refreshEvents: deps.catalog.refreshMarkets ? (ids, candidates) => deps.catalog.refreshMarkets!(ids, candidates) : undefined,
        origin: { groupId: window.groupId, memberId, messageId },
        logger: deps.logger,
      });
      if (proposal.basket) {
        const basket = proposal.basket;
        const beliefs = partsOf(basket).map(({ belief }) => belief);
        const amountMicros = previewAmount(minimumOf(basket));
        const cardLines = formatDmPortfolioCard(proposal, amountMicros, current);
        return {
          beliefs,
          decide(at) {
            const past = history(memberId);
            if (past.filter((offer) => offer.offeredAt > at - config.dailyWindowMs).length >= config.dailyCap) {
              return { offer: null, reason: "daily_cap" };
            }
            const fresh = { ...basket, offeredAt: at };
            const keys = offerKeys(fresh);
            const active = (offer: PastOffer) =>
              offer.status === "called" || (offer.status === "open" && at - offer.offeredAt < config.offerLifetimeMs);
            const sameKey = (a: (typeof keys)[number], b: (typeof keys)[number]) =>
              (a.kind === "price" && b.kind === "price" && a.symbol === b.symbol && a.direction === b.direction)
              || (a.kind === "event" && b.kind === "event" && a.eventId === b.eventId && a.outcome === b.outcome);
            // Block exact duplicate active portfolios in a DM, without rejecting a different multi-asset
            // portfolio just because one holding overlaps with an earlier card (e.g. "AI & gold" then "short big tech").
            const repeated = past.some((offer) =>
              active(offer)
              && offer.keys.length === keys.length
              && keys.every((key) => offer.keys.some((prior) => sameKey(key, prior))),
            );
            if (repeated) return { offer: null, reason: "repeat" };
            const kinds = new Set(fresh.legs.map((leg) => leg.kind));
            return {
              offer: {
                beliefs,
                basket: fresh,
                text: {
                  chatLines: [],
                  card: {
                    lines: cardLines,
                    amountMicros,
                    ...(kinds.has("perp") && kinds.has("event") && !kinds.has("spot") ? { drop: "event" as const } : {}),
                  },
                },
              },
              reason: null,
            };
          },
        };
      }
      if (proposal.shortfall || proposal.leftOut.length) {
        const parts = [
          proposal.shortfall?.toLowerCase(),
          ...proposal.leftOut.length
            ? [`left out: ${proposal.leftOut.map(({ ticker, reason }) => `${ticker} (${reason})`).join(" · ")}`]
            : [],
        ].filter(Boolean);
        return {
          beliefs: [],
          decide: () => ({ offer: null, reason: "no_market", reply: parts.join("\n") }),
        };
      }
      return undefined;
    };

    if (text && (request.forcePortfolio || isPortfolioPrompt(text, current))) {
      const themePlan = await buildThemePlan();
      if (themePlan && (themePlan.beliefs.length > 0 || !request.forcePortfolio)) return themePlan;
    }
    // For single-asset DM takes, don't let an earlier multi-asset portfolio card block a standalone single-asset card.
    const singleHistory = (id: string) => history(id).filter((offer) => offer.keys.length <= 1);
    const singlePlan = await fallback({ ...request, history: singleHistory });
    const probe = singlePlan.decide(now);
    if (probe.offer) {
      const offer = probe.offer;
      const singleLines = formatDmSingleCard(offer.basket, offer.text.card.amountMicros, current);
      return {
        beliefs: singlePlan.beliefs,
        decide(at) {
          const decided = singlePlan.decide(at);
          if (!decided.offer) return decided;
          return {
            ...decided,
            offer: {
              ...decided.offer,
              text: {
                ...decided.offer.text,
                card: {
                  ...decided.offer.text.card,
                  lines: singleLines,
                },
              },
            },
          };
        },
      };
    }
    // Friendly, jargon-free explanation when trying to short a spot-only asset (e.g. "short exxon", "short lockheed").
    const spotList = (current.spots ?? []).filter(isPricedSpot).map((token) => ({
      symbol: token.symbol, name: token.name, mint: token.mint, tradable: true,
    }));
    const firstPrice = singlePlan.beliefs.find((belief) => belief.kind === "price");
    if (firstPrice?.kind === "price" && firstPrice.direction === "down" && (probe.reason === "no_market" || probe.reason === "unknown_subject")) {
      const named = namedIn(text, current);
      for (const { symbol } of named) {
        const where = availability(symbol, current, spotList, true, { side: "short" });
        if (where.reason === "can't short spot") {
          return {
            beliefs: singlePlan.beliefs,
            decide: () => ({
              offer: null,
              reason: "no_market",
              reply: `can't short ${displayTicker(symbol).toLowerCase()} here — you can go long it instead.`,
            }),
          };
        }
      }
    }
    // Promote an unmatched single directional take to the portfolio engine ONLY when it actually matches a curated
    // theme or real BM25 catalog hits — never for an unlisted single stock (e.g. "jpmorgan") or unmatched event.
    if (text && singlePlan.beliefs.length > 0 && namedIn(text, current).length === 0
      && (probe.reason === "no_market" || probe.reason === "unknown_subject")) {
      const hasTheme = matchThemes(text).length > 0;
      const hasHits = hasTheme || buildShortlist({
        theme: text, named: [], excluded: new Set(), catalog: current, spot: spotList, preferSpot: true,
      }).holdable >= 2;
      if (hasHits) {
        const themePlan = await buildThemePlan();
        if (themePlan && themePlan.beliefs.length > 0) return themePlan;
      }
    }
    return singlePlan;
  };
}
export function beliefPortfolio(
  deps: Omit<OfferDeps, "history"> & { readBeliefs: (window: ChatWindow, now: number) => Promise<Belief[]> },
): PortfolioBuilder {
  return async ({ window, messageId, now, history }) => {
    const beliefs = (await deps.readBeliefs(window, now)).filter((belief) => belief.messageIds[0] === messageId);
    const prepared = await prepareOffers(beliefs, { ...deps, history }, now);
    return {
      beliefs,
      decide(at) {
        const { decided, offers } = decideTakes(beliefs, prepared, { catalog: deps.catalog, history }, at);
        const [offer] = offers;
        if (offer) return { offer, reason: null };
        const first = beliefs.map((belief) => decided.get(belief.id)).find((decision) => decision !== undefined);
        return { offer: null, reason: first?.kind === "none" ? first.reason : "no_market" };
      },
    };
  };
}
