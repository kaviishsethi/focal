// The deterministic half of a belief-to-portfolio build: whatever proposed the picks (the model or the offline theme
// engine), code alone decides what goes in. Each pick is checked against the live catalog (and spot tokens, when
// given) and the person's exclusions; what can't be held is left out with the reason in plain words; the weights are an
// equal split summing to 10,000 bps; and the perp and event holdings become one executable focal Basket, each holding
// its own thesis part, so sizeBasket gives each part an equal share and payoff reads every leg.
import { createHash } from "node:crypto";
import { MICRO_PER_CENT } from "../basket/config.ts";
import { words } from "../basket/claims.ts";
import { inWindow, quoteClaim } from "../basket/event.ts";
import { divideUp } from "../basket/money.ts";
import { quotePerp } from "../basket/perp.ts";
import { isPricedSpot, quoteSpot } from "../basket/spot.ts";
import { minimumOf, sizeBasket } from "../basket/size.ts";
import type { SizedBasket } from "../basket/size.ts";
import type { Basket, Catalog, EventBelief, EventMarket, Instrument, Leg, PriceBelief, ThesisPart } from "../basket/types.ts";
import { basketNameOf, cleanRationale, portfolioLimits, portfolioName } from "./constraints.ts";
import { assetInfo, availability, canonicalSymbol, catalogInstrument, coverageLine, eventWindow, themeEvent } from "./themes.ts";
import type { Shortlist } from "./themes.ts";
import type {
  PortfolioConstraints, PortfolioHolding, PortfolioLeftOut, PortfolioPick, PortfolioProposal, SpotToken,
} from "./types.ts";

/** Who said the belief: the beliefs behind the basket's parts carry it, as a chat's do. */
export interface PortfolioOrigin {
  groupId: string;
  memberId: string;
  messageId: string;
}

export interface BuildPortfolioInput {
  thesis: string;
  constraints: PortfolioConstraints;
  picks: readonly PortfolioPick[];
  /** The proposer's name and summary, already cleaned (portfolioName, cleanSummary). */
  name: string;
  summary: string;
  engine: PortfolioProposal["engine"];
  catalog: Catalog;
  now: number;
  /** The shortlist the picks came from: its theme leaders that can't be held, and excluded matches, are said. */
  shortlist?: Shortlist;
  spot?: readonly SpotToken[];
  preferSpot?: boolean;
  origin?: PortfolioOrigin;
}

interface Draft {
  symbol: string;
  name: string;
  venueKind: PortfolioHolding["venueKind"];
  side: PortfolioHolding["side"];
  rationale: string;
  leg: Leg | null;
  instrument: Instrument | null;
  market: EventMarket | null;
}

const reasons = {
  excluded: "excluded by your rule",
  closed: "market closed",
  thin: "too thin to price right now",
  noPrice: "no live price right now",
} as const;

/** Equal weights in basis points summing to 10,000: the leftover basis points go to the first holdings. */
export function equalBps(count: number): number[] {
  if (count <= 0) return [];
  const base = Math.floor(10_000 / count);
  return Array.from({ length: count }, (_, index) => base + (index < 10_000 - base * count ? 1 : 0));
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The question an event market asks, as one line: "Fed Decision in December? No change". */
export const questionOf = (market: Pick<EventMarket, "eventTitle" | "title">) =>
  `${market.eventTitle.trim()} ${market.title.trim()}`.replace(/\s+/g, " ");

const shortfallLine = (asked: number, kept: number) =>
  `Asked for ${asked} ${asked === 1 ? "holding" : "holdings"}; ${kept} fit and can be held right now.`;

/** The verified portfolio for a proposer's picks: see the file's opening comment. */
export function buildPortfolio(input: BuildPortfolioInput): PortfolioProposal {
  const { thesis, constraints, catalog, now, shortlist } = input;
  const spot = input.spot ?? [];
  const excluded = new Set(constraints.excludedSymbols);
  const maxAssets = Math.min(constraints.count ?? portfolioLimits.defaultCount, portfolioLimits.maxHoldings);
  const leftOut: PortfolioLeftOut[] = [];
  const say = (entry: PortfolioLeftOut) => {
    if (!leftOut.some(({ ticker }) => ticker === entry.ticker)) leftOut.push(entry);
  };
  const drafts: Draft[] = [];
  const seen = new Set<string>();
  const seenNames = new Set<string>();
  const picksToProcess: PortfolioPick[] = [...input.picks];
  if (constraints.namedOnly) {
    const pickedSymbols = new Set(
      picksToProcess.filter((pick): pick is Extract<PortfolioPick, { kind: "asset" }> => pick.kind === "asset")
        .map((pick) => canonicalSymbol(pick.symbol)),
    );
    for (const symbol of constraints.named) {
      if (!pickedSymbols.has(symbol)) {
        picksToProcess.push({
          kind: "asset",
          symbol,
          side: constraints.direction === "short" ? "short" : "long",
          rationale: assetInfo[symbol]?.blurb ?? `Tracks ${symbol}.`,
        });
      }
    }
  }

  for (const pick of picksToProcess) {
    if (pick.kind !== "asset") continue;
    const symbol = canonicalSymbol(pick.symbol);
    if (!/^[A-Za-z0-9]{1,12}$/.test(symbol) || seen.has(symbol)) continue;
    seen.add(symbol);
    if (constraints.namedOnly && !constraints.named.includes(symbol)) continue;
    const instrument = catalogInstrument(symbol, catalog) ?? null;
    const info = assetInfo[symbol];
    const name = info?.name ?? instrument?.name ?? symbol;
    const normalizedName = name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (normalizedName.length >= 4 && seenNames.has(normalizedName)) continue;
    if (excluded.has(symbol)) {
      say({ ticker: symbol, name, reason: reasons.excluded });
      continue;
    }
    const where = availability(symbol, catalog, spot, input.preferSpot === true, {
      side: pick.side,
      excludePerps: constraints.excludePerps === true,
    });
    if (where.status !== "eligible" && where.status !== "spot") {
      say({ ticker: symbol, name, reason: where.reason ?? reasons.noPrice });
      continue;
    }
    if (drafts.length >= maxAssets) {
      if (constraints.named.includes(symbol) || (constraints.countAsked !== undefined && constraints.countAsked > maxAssets)) {
        say({ ticker: symbol, name, reason: constraints.count !== undefined && constraints.count <= portfolioLimits.maxHoldings
          ? `past the ${maxAssets} holdings you asked for` : `a portfolio holds at most ${portfolioLimits.maxHoldings}` });
      }
      continue;
    }
    const rationale = cleanRationale(pick.rationale) || info?.blurb || `Tracks ${name}.`;
    if (where.status === "spot") {
      const spotMarket = catalog.spots?.find((candidate) => candidate.symbol === where.spot!.symbol && isPricedSpot(candidate));
      const leg = spotMarket && isPricedSpot(spotMarket) ? quoteSpot(spotMarket) : null;
      const spotInstrument = leg ? { symbol: spotMarket!.symbol, name: spotMarket!.name, assetClass: spotMarket!.assetClass ?? "crypto" as const } : null;
      if (normalizedName.length >= 4) seenNames.add(normalizedName);
      drafts.push({
        symbol: where.spot!.symbol, name: where.spot!.name, venueKind: "spot", side: "long", rationale,
        leg, instrument: spotInstrument, market: null,
      });
      continue;
    }
    const market = catalog.perps.find((perp) => perp.symbol === instrument!.symbol);
    const leg = market?.mark ? quotePerp({ ...market, mark: market.mark }, pick.side === "short" ? "down" : "up") : null;
    if (!leg) {
      say({ ticker: symbol, name, reason: reasons.noPrice });
      continue;
    }
    if (normalizedName.length >= 4) seenNames.add(normalizedName);
    drafts.push({ symbol: instrument!.symbol, name, venueKind: "perp", side: pick.side, rationale, leg, instrument, market: null });
  }

  let events = 0;
  const eventIds = new Set<string>();
  for (const pick of input.picks) {
    if (pick.kind !== "event") continue;
    const market = catalog.events.find(({ marketId }) => marketId === pick.marketId);
    // A market ID that isn't in the catalog is one the proposer made up: nothing to say about it.
    if (!market || eventIds.has(market.eventId)) continue;
    const question = questionOf(market);
    if (constraints.excludeEvents) {
      say({ ticker: market.marketId, name: question, reason: reasons.excluded });
      continue;
    }
    if (events >= portfolioLimits.maxEvents || drafts.length >= portfolioLimits.maxHoldings) continue;
    if (!inWindow(market, eventWindow, now)) {
      say({ ticker: market.marketId, name: question, reason: reasons.closed });
      continue;
    }
    const leg = quoteClaim(market, pick.outcome);
    if (!leg) {
      say({ ticker: market.marketId, name: question, reason: reasons.thin });
      continue;
    }
    eventIds.add(market.eventId);
    events++;
    const rationale = cleanRationale(pick.rationale) || `Pays if “${question}” resolves ${pick.outcome}.`;
    drafts.push({ symbol: market.marketId, name: question, venueKind: "event", side: pick.outcome, rationale, leg, instrument: null, market });
  }

  // Theme leaders and named assets that can't be held, and fitting ones the person excluded: said, never silent.
  if (shortlist) {
    const room = drafts.length + 4;
    shortlist.candidates.forEach((candidate, rank) => {
      const holdable = candidate.status === "eligible" || candidate.status === "spot";
      if (holdable || (!candidate.named && rank >= room)) return;
      if (constraints.namedOnly && !candidate.named) return;
      say({ ticker: candidate.symbol, name: candidate.name, reason: candidate.reason ?? reasons.noPrice });
    });
    for (const candidate of shortlist.excluded.slice(0, 6)) say({ ticker: candidate.symbol, name: candidate.name, reason: reasons.excluded });
  }
  // Always confirm any explicit asset exclusion the user wrote ("without TSLA"), even if it wasn't in the matched theme.
  for (const symbol of constraints.excludedSymbols.slice(0, 6)) {
    const info = assetInfo[symbol];
    say({ ticker: symbol, name: info?.name ?? symbol, reason: reasons.excluded });
  }

  const assetsKept = drafts.filter(({ venueKind }) => venueKind !== "event").length;
  const asked = constraints.countAsked ?? constraints.count;
  let shortfall: string | undefined;
  if (asked !== undefined && asked > portfolioLimits.maxHoldings && assetsKept >= portfolioLimits.maxHoldings) {
    shortfall = `Asked for ${asked} holdings; a portfolio holds at most ${portfolioLimits.maxHoldings}, so this has the top ${assetsKept}.`;
  } else if (constraints.count !== undefined && assetsKept < Math.min(constraints.count, portfolioLimits.maxHoldings)) {
    shortfall = shortfallLine(asked ?? constraints.count, assetsKept);
  }

  const id = hash([thesis, now, drafts.map(({ symbol, side }) => `${symbol}:${side}`)]).slice(0, 16);
  const coverage = [
    shortlist ? coverageLine(shortlist, constraints.theme || thesis) : `Checked ${input.picks.length} picks against live markets.`,
    ...constraints.unresolvedExclusions.length
      ? [`Couldn't match ${constraints.unresolvedExclusions.map((term) => `“${term}”`).join(", ")} to an asset, so nothing was left out for it.`]
      : [],
  ].join(" ");
  const base = {
    id, name: input.name || basketNameOf(thesis), thesis, summary: input.summary, leftOut, coverage,
    ...constraints.unresolvedExclusions.length && { unresolvedExclusions: constraints.unresolvedExclusions },
    asOf: now, engine: input.engine,
  };

  const singleAllowed = drafts.length === 1 && drafts[0]?.leg !== null && (
    constraints.countAsked === 1
    || (shortlist !== undefined && shortlist.themes.length > 0 && shortlist.themes.every((theme) => theme.members.length === 1))
  );
  if (drafts.length < 2 && !singleAllowed) {
    const [one] = drafts;
    const why = one
      ? `Only ${one.name} can be held right now, and a portfolio needs 2. You could take ${one.name} on its own.`
      : "Nothing that fits is listed right now.";
    return { ...base, holdings: [], shortfall: shortfall ? `${shortfall} ${why}` : why, basket: null };
  }

  const bps = equalBps(drafts.length);
  const origin = input.origin ?? { groupId: "portfolio", memberId: "portfolio", messageId: id };
  const parts = drafts.flatMap((draft): (ThesisPart & { leg: Leg })[] => {
    if (!draft.leg) return [];
    const beliefBase = {
      id: hash([origin.groupId, origin.messageId, draft.symbol, draft.side]).slice(0, 32),
      groupId: origin.groupId, memberId: origin.memberId, messageIds: [origin.messageId],
      quote: thesis, confidence: "medium" as const, tell: null, at: now,
    };
    if (draft.market) {
      const claim = questionOf(draft.market);
      const belief: EventBelief = {
        ...beliefBase, kind: "event", claim, stance: draft.side === "no" ? "no" : "yes", horizon: "unspecified",
        topics: [...words(claim)].slice(0, 6),
      };
      return [{ belief, instrument: null, leg: draft.leg }];
    }
    const instrument = draft.instrument!;
    const belief: PriceBelief = {
      ...beliefBase, kind: "price", subject: draft.name, ticker: instrument.symbol, assetClass: instrument.assetClass,
      direction: draft.side === "short" ? "down" : "up", horizon: "months",
    };
    return [{ belief, instrument, leg: draft.leg }];
  });

  let basket: Basket | null = null;
  const [primary, ...rest] = parts;
  if (primary) {
    basket = {
      belief: primary.belief, instrument: primary.instrument, offeredAt: now,
      legs: [primary.leg, ...rest.map(({ belief, leg }) => ({ ...leg, beliefId: belief.id }))],
      ...rest.length && { also: rest.map(({ belief, instrument }) => ({ belief, instrument })) },
    };
  }
  const holdings: PortfolioHolding[] = drafts.map((draft, index) => ({
    symbol: draft.symbol, name: draft.name, venueKind: draft.venueKind, side: draft.side, targetBps: bps[index]!,
    rationale: draft.rationale,
    leg: basket?.legs.find((leg) => (leg.kind === "event" ? leg.marketId : leg.symbol) === draft.symbol) ?? null,
  }));
  return { ...base, holdings, ...shortfall && { shortfall }, basket };
}

// ---------- The offline engine ----------

/**
 * The picks the deterministic engine proposes from a shortlist: the named assets alone for a named-only ask, else the
 * best-scored holdable candidates up to the count, each with its curated line, and the theme's event hedge when one
 * can be priced right now and there's room.
 */
export function deterministicProposal(input: {
  thesis: string;
  constraints: PortfolioConstraints;
  shortlist: Shortlist;
  catalog: Catalog;
  now: number;
}): { name: string; summary: string; picks: PortfolioPick[] } {
  const { thesis, constraints, shortlist, catalog, now } = input;
  const target = Math.min(constraints.count ?? portfolioLimits.defaultCount, portfolioLimits.maxHoldings);
  const holdable = shortlist.candidates.filter(({ status, score }) => (status === "eligible" || status === "spot") && score >= 1);
  const chosen = constraints.namedOnly
    ? constraints.named.flatMap((symbol) => shortlist.candidates.filter((candidate) => candidate.symbol === symbol))
    : holdable.slice(0, target);
  const picks: PortfolioPick[] = chosen.map(({ symbol, side, blurb }) => ({ kind: "asset", symbol, side, rationale: blurb }));
  const held = chosen.filter(({ status }) => status === "eligible" || status === "spot").length;
  if (!constraints.namedOnly && !constraints.excludeEvents && held < portfolioLimits.maxHoldings) {
    const hedge = themeEvent(shortlist.themes, catalog.events, now);
    if (hedge) picks.push({ kind: "event", marketId: hedge.market.marketId, outcome: hedge.outcome, rationale: hedge.why });
  }
  const [lead] = shortlist.themes;
  return {
    name: constraints.namedOnly ? basketNameOf(thesis) : portfolioName(undefined, thesis, shortlist.themes),
    summary: constraints.namedOnly
      ? "An equal-weight portfolio of the assets you named."
      : lead
        ? (constraints.direction === "short" ? `An equal-weight short basket expressing the opposite side of ${lead.label}.` : lead.summary)
        : constraints.named.length > 0
          ? "An equal-weight portfolio of the assets you named."
          : "An equal-weight portfolio built from matching markets.",
    picks,
  };
}

// ---------- Sizing ----------

const floorCents = (micros: bigint) => micros / MICRO_PER_CENT * MICRO_PER_CENT;

/** The share of the portfolio its basket carries (the perp and event holdings), in basis points. */
export const basketShareBps = (proposal: Pick<PortfolioProposal, "holdings">) =>
  proposal.holdings.reduce((sum, holding) => sum + (holding.leg ? holding.targetBps : 0), 0);

/** The least whole-cent amount a call on the whole portfolio takes; null without a basket. */
export function portfolioMinimum(proposal: Pick<PortfolioProposal, "basket" | "holdings">): bigint | null {
  if (!proposal.basket) return null;
  const share = BigInt(basketShareBps(proposal));
  return divideUp(divideUp(minimumOf(proposal.basket) * 10_000n, share), MICRO_PER_CENT) * MICRO_PER_CENT;
}

/** The portfolio sized for an amount: its basket at the basket's share (sizeBasket), and each spot holding's amount. */
export function sizePortfolio(
  proposal: Pick<PortfolioProposal, "basket" | "holdings">, amountMicros: bigint,
): { basketMicros: bigint; basket: SizedBasket | null; spot: { symbol: string; amountMicros: bigint }[] } {
  const basketMicros = floorCents(amountMicros * BigInt(basketShareBps(proposal)) / 10_000n);
  return {
    basketMicros,
    basket: proposal.basket ? sizeBasket(proposal.basket, basketMicros) : null,
    spot: proposal.holdings.filter(({ venueKind }) => venueKind === "spot")
      .map(({ symbol, targetBps }) => ({ symbol, amountMicros: floorCents(amountMicros * BigInt(targetBps) / 10_000n) })),
  };
}
