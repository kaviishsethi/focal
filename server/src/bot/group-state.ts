// A group's standing, read once from the database and the catalog: what each member holds now and
// what it's worth, what they closed and what it paid, and the boards built from those. The chat's
// commands ("bags", "board", …), the tracker's roasts and the public HTTP API all read it from here,
// so every number a member sees anywhere is the same number.
//
// Every figure is integer micro-USD from code. An open basket is valued the way tracking values it:
// a perp at the catalog's mark, an event leg at its side's mid (or at its resolution, read or already
// said by tracking). A basket the catalog can't value right now (a stale mark, an empty side) counts
// at what went in, flat, rather than at a guess. A basket whose every leg is an event leg on a
// resolved market is settled: still held until it's folded or paid, but closed at its payout on
// every board.
//
// Who's who: trades are under the member's phone handle (their wallet's key); beliefs are under the
// chat handle that said them. On iMessage they're the same; elsewhere `identities` maps one to the
// other when it's given. Names come from ChatMembers, which names either handle the same way.
import type { DatabaseSync } from "node:sqlite";
import type { Basket, Catalog } from "../basket/index.ts";
import type { ExecutionStorage } from "../execution/storage.ts";
import type { BeliefReceipt } from "../receipts/storage.ts";
import {
  buildGroupRecap, computeAllTalkBoard, computeLeaderboard, computeRivalries, computeStandings,
} from "../social/index.ts";
import type {
  AllTalkRow, BeliefSnapshot, CardParticipant, ForecastVerdict, FrozenForecast, GroupRecap, LeaderboardRow, LegSpend,
  MemberIdentity, Rivalry, RivalryCard, SocialStorage, StandingRow, TradeRecord,
} from "../social/index.ts";
import { decodeLegs, groupBy, legSpend, openHoldings } from "../tracking/holdings.ts";
import type { HeldLeg, Holding } from "../tracking/holdings.ts";
import { eventValue, perpValue, spotValue } from "../tracking/value.ts";
import type { MarketState } from "../tracking/value.ts";
import { basketSubject } from "../tracking/voice.ts";
import type { ChatApp } from "../wallets/identities.ts";
import { paperCloses } from "./executor.ts";
import type { ChatMembers } from "./members.ts";
import { isFadeOffer, parentOffer, readBasket } from "./storage.ts";

/** One member's held basket, valued now. */
export interface OpenPosition {
  confirmationId: number;
  mode: "paper" | "live";
  /** The offer it was called on: the card's, or a variant's (a fade, one leg of the card). */
  offerId: string;
  /** The card it belongs to. */
  cardOfferId: string;
  side: "call" | "fade";
  handle: string;
  name: string;
  subject: string;
  basket: Basket;
  legs: readonly HeldLeg[];
  spentMicros: bigint;
  /** What it's worth now, or null when the catalog can't value it this moment. */
  valueMicros: bigint | null;
  /** Every leg is an event leg whose market has resolved: its value is its payout, and it's closed. */
  settled: boolean;
}

export interface GroupState {
  groupId: string;
  app: ChatApp | undefined;
  members: MemberIdentity[];
  /** Every basket still held, settled ones (flagged) among them. */
  openHoldings: OpenPosition[];
  /** Every basket in the group, open (valued now) and closed (what it paid). */
  trades: TradeRecord[];
  leaderboard: LeaderboardRow[];
  /** Walletless forecast accuracy standings from immutable frozen forecasts and verdicts. */
  standings: StandingRow[];
  allTalk: AllTalkRow[];
  rivalries: Rivalry[];
  recap: GroupRecap;
  receipts: BeliefReceipt[];
}

export interface StateSources {
  db: DatabaseSync;
  members: Pick<ChatMembers, "names" | "list">;
  catalog: Catalog;
  now: number;
  execution?: Pick<ExecutionStorage, "openPositions" | "run" | "steps" | "closedPositions">;
  /** Market reads the caller already has (the tracker's), by Jupiter market ID; they win over the catalog's quotes. */
  markets?: ReadonlyMap<string, MarketState>;
  /** Chat handle to phone handle, for beliefs said from a non-phone identity. */
  identities?: { member(app: ChatApp, handle: string): string | undefined };
}

export interface GroupStateInput extends StateSources {
  groupId: string;
  social?: Pick<SocialStorage, "snapshotsForGroup"> & Partial<Pick<SocialStorage, "forecastsForGroup" | "verdictsForGroup">>;
  receipts?: { byGroup(groupId: string, limit?: number): BeliefReceipt[] };
}

/** A member's name in a group, each group's names read once (ChatMembers.names). */
function namer(sources: Pick<StateSources, "db" | "members">): (groupId: string, handle: string) => string {
  const groups = new Map<string, (handle: string) => string>();
  return (groupId, handle) => {
    let names = groups.get(groupId);
    if (!names) groups.set(groupId, names = sources.members.names(groupApp(sources.db, groupId), groupId));
    return names(handle);
  };
}

const subjectOf = (basket: Basket) => {
  const subject = basketSubject(basket);
  return "ticker" in subject ? subject.ticker : subject.bet;
};

/** The chat app a group is on, from focal's record of its reads. */
export function groupApp(db: DatabaseSync, groupId: string): ChatApp | undefined {
  const row = db.prepare("SELECT app FROM reads WHERE groupId = ?").get(groupId);
  return row ? (String(row.app) as ChatApp) : undefined;
}

/** An event leg's market as the catalog quotes it: each side's best bid (sell) and best ask (buy). */
function catalogState(catalog: Catalog, marketId: string): MarketState {
  const market = catalog.events.find((candidate) => candidate.marketId === marketId);
  if (!market) return { kind: "unknown" };
  const quote = (bid: bigint | null, ask: bigint | null) => (bid !== null && ask !== null && bid > 0n && bid <= ask ? { bid, ask } : null);
  return { kind: "open", yes: quote(market.sellYesPriceUsd, market.buyYesPriceUsd), no: quote(market.sellNoPriceUsd, market.buyNoPriceUsd) };
}

/** A held basket's worth now, or null when any leg can't be valued. */
export function valueLegs(legs: readonly HeldLeg[], sources: Pick<StateSources, "catalog" | "markets">): bigint | null {
  const perps = new Map(sources.catalog.perps.map((market) => [market.symbol, market]));
  const spots = new Map((sources.catalog.spots ?? []).map((market) => [market.mint, market]));
  let total = 0n;
  for (const leg of legs) {
    const worth = leg.kind === "perp" ? perpValue(leg, perps.get(leg.symbol))
      : leg.kind === "spot" ? spotValue(leg, spots.get(leg.mint))
        : eventValue(leg, sources.markets?.get(leg.marketId) ?? catalogState(sources.catalog, leg.marketId));
    if (worth === undefined) return null;
    total += worth;
  }
  return total;
}

/** What the held positions are worth, every group's or one group's, each flagged when it has settled. */
export function readOpenPositions(sources: StateSources, groupId?: string): OpenPosition[] {
  const { db, execution } = sources;
  const held: Holding[] = openHoldings(db, execution ?? { openPositions: () => [], run: () => undefined, steps: () => [] });
  const markets = withResolutions(db, sources.markets);
  const nameOf = namer(sources);
  return held.filter((holding) => groupId === undefined || holding.groupId === groupId).map((holding) => ({
    confirmationId: holding.confirmationId,
    mode: holding.mode,
    offerId: holding.offerId,
    cardOfferId: parentOffer(db, holding.offerId) ?? holding.offerId,
    side: isFadeOffer(holding.offerId) ? "fade" : "call",
    handle: holding.handle,
    name: nameOf(holding.groupId, holding.handle),
    subject: subjectOf(holding.basket),
    basket: holding.basket,
    legs: holding.legs,
    spentMicros: holding.amountMicros,
    valueMicros: valueLegs(holding.legs, { catalog: sources.catalog, markets }),
    settled: holding.legs.every((leg) => leg.kind === "event" && markets.get(leg.marketId)?.kind === "resolved"),
  }));
}

/** A closed basket, with the card it belongs to. */
interface ClosedTrade extends TradeRecord {
  cardOfferId: string;
}

/** Every closed basket, paper and live, one per opening confirmation. */
function readClosedTrades(sources: StateSources, groupId?: string): ClosedTrade[] {
  const { db, execution } = sources;
  const offerGroup = db.prepare("SELECT groupId FROM offers WHERE id = ?");
  const paperLegs = db.prepare("SELECT legs FROM paper_executions WHERE confirmation_id = ? AND legs IS NOT NULL");
  const closed: ClosedTrade[] = [];
  const nameOf = namer(sources);
  const add = (
    offerId: string, handle: string, spent: bigint, proceeds: bigint, at: number, paper: boolean, legs: readonly LegSpend[],
  ) => {
    const group = offerGroup.get(offerId);
    const basket = readBasket(db, offerId);
    if (!group || !basket || (groupId !== undefined && String(group.groupId) !== groupId)) return;
    closed.push({
      groupId: String(group.groupId), offerId, cardOfferId: parentOffer(db, offerId) ?? offerId, handle,
      memberName: nameOf(String(group.groupId), handle), side: isFadeOffer(offerId) ? "fade" : "call", spentMicros: spent,
      currentOrProceedsMicros: proceeds, closed: true, subject: subjectOf(basket), at, paper, legs,
    });
  };
  for (const close of paperCloses(db)) {
    const row = paperLegs.get(close.openConfirmationId);
    const legs = row ? decodeLegs(String(row.legs)).map(legSpend) : [];
    add(close.offerId, close.handle, close.spentMicros, close.proceedsMicros, close.closedAt, true, legs);
  }
  // A live close is recorded per position under the close confirmation, whose ref names the opening one.
  const opening = db.prepare(`
    SELECT o.ref FROM money_confirmations c JOIN money_confirmations o ON 'close:' || o.id = c.ref WHERE c.id = ? AND o.kind = 'basket'
  `);
  const byClose = groupBy(execution?.closedPositions() ?? [], (position) => position.confirmationId);
  for (const [confirmationId, positions] of byClose) {
    const row = opening.get(confirmationId);
    if (!row) continue;
    const spent = positions.reduce((sum, position) => sum + position.spentMicros, 0n);
    const proceeds = positions.reduce((sum, position) => sum + position.proceedsMicros, 0n);
    const legs = positions.map(({ market, side, spentMicros }) => ({ market, side, spentMicros }));
    add(String(row.ref), positions[0]!.handle, spent, proceeds, Math.max(...positions.map((position) => position.closedAt)), false, legs);
  }
  return closed.sort((a, b) => a.at - b.at);
}

/**
 * Every basket as the social game scores it: open ones at their worth now, closed ones at what they
 * paid, settled ones (every leg resolved) closed at their payout.
 */
export function readTrades(
  sources: StateSources, groupId?: string, positions: readonly OpenPosition[] = readOpenPositions(sources, groupId),
): (TradeRecord & { cardOfferId: string })[] {
  const open = positions.map((position) => ({
    groupId: position.basket.belief.groupId, offerId: position.offerId, cardOfferId: position.cardOfferId, handle: position.handle,
    memberName: position.name, side: position.side, spentMicros: position.spentMicros,
    currentOrProceedsMicros: position.valueMicros ?? position.spentMicros, closed: position.settled, subject: position.subject,
    at: position.basket.offeredAt, paper: position.mode === "paper", legs: position.legs.map(legSpend),
  }));
  return [...readClosedTrades(sources, groupId), ...open];
}

/** Fresh marks by Phoenix symbol, for scoring beliefs. */
export function marksOf(catalog: Catalog): Map<string, bigint> {
  return new Map(catalog.perps.flatMap((market) => (market.mark !== null && market.mark > 0n ? [[market.symbol, market.mark] as const] : [])));
}

/**
 * Markets known to have resolved: the reads given, and every resolution tracking has already said,
 * whose side follows from the held leg and whether it won.
 */
export function knownResolutions(db: DatabaseSync, markets?: ReadonlyMap<string, MarketState>): Map<string, "yes" | "no"> {
  const resolved = new Map<string, "yes" | "no">();
  const tracked = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'basket_resolutions'").get();
  if (tracked) {
    const live = db.prepare("SELECT side FROM execution_positions WHERE confirmation_id = ? AND market = ? LIMIT 1");
    const paper = db.prepare("SELECT legs FROM paper_executions WHERE confirmation_id = ?");
    const hasLive = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'execution_positions'").get();
    for (const row of db.prepare("SELECT confirmation_id, market_id, won FROM basket_resolutions").all()) {
      const marketId = String(row.market_id);
      let side = hasLive ? live.get(Number(row.confirmation_id), marketId)?.side : undefined;
      if (side === undefined) {
        const legs = paper.get(Number(row.confirmation_id))?.legs;
        const leg = typeof legs === "string"
          ? (JSON.parse(legs) as { kind: string; marketId?: string; outcome?: string }[]).find((l) => l.kind === "event" && l.marketId === marketId)
          : undefined;
        side = leg?.outcome;
      }
      if (side !== "yes" && side !== "no") continue;
      resolved.set(marketId, row.won === 1 ? side : side === "yes" ? "no" : "yes");
    }
  }
  for (const [marketId, state] of markets ?? []) if (state.kind === "resolved") resolved.set(marketId, state.result);
  return resolved;
}

/**
 * The market reads to value by: every resolution tracking has already said, under the reads given,
 * which win where they name the same market. A settled leg is then worth its payout, not what went in.
 */
function withResolutions(db: DatabaseSync, markets?: ReadonlyMap<string, MarketState>): Map<string, MarketState> {
  const merged = new Map<string, MarketState>();
  for (const [marketId, result] of knownResolutions(db)) merged.set(marketId, { kind: "resolved", result });
  for (const [marketId, state] of markets ?? []) merged.set(marketId, state);
  return merged;
}

/** The group's members by name: the chat's own list, and anyone who traded or said a belief there. */
function groupMembers(
  sources: Pick<StateSources, "members">, app: ChatApp | undefined, groupId: string, handles: Iterable<string>,
): MemberIdentity[] {
  const named = new Map<string, string>();
  const nameOf = sources.members.names(app, groupId);
  for (const member of sources.members.list(app, groupId)) named.set(member.handle, member.name);
  for (const handle of handles) if (!named.has(handle)) named.set(handle, nameOf(handle));
  return [...named].map(([handle, name]) => ({ handle, name })).sort((a, b) => (a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0));
}

export function groupForecastRecord(
  input: Pick<GroupStateInput, "db" | "groupId" | "members" | "social">,
): { standings: StandingRow[]; verdicts: ForecastVerdict[] } {
  const { db, groupId, social } = input;
  const app = groupApp(db, groupId);
  // Use the chat author frozen on the call, so connecting a wallet cannot change their record.
  const forecasts: FrozenForecast[] = social?.forecastsForGroup?.(groupId) ?? [];
  const verdicts: ForecastVerdict[] = social?.verdictsForGroup?.(groupId) ?? [];
  const members = groupMembers(input, app, groupId, [
    ...forecasts.map((forecast) => forecast.memberId),
    ...verdicts.map((verdict) => verdict.memberId),
  ]);
  return { standings: computeStandings({ members, verdicts, forecasts, groupId }), verdicts };
}

export function readGroupState(input: GroupStateInput): GroupState {
  const { db, groupId, catalog, now, social, receipts, identities } = input;
  const app = groupApp(db, groupId);
  const positions = readOpenPositions(input, groupId);
  const trades = readTrades(input, groupId, positions);
  const phone = (handle: string) => (app && identities?.member(app, handle)) || handle;
  const snapshots: BeliefSnapshot[] = (social?.snapshotsForGroup(groupId) ?? []).map((snap) => ({ ...snap, memberId: phone(snap.memberId) }));
  const members = groupMembers(input, app, groupId, [...trades.map((trade) => trade.handle), ...snapshots.map((snap) => snap.memberId)]);
  const marks = marksOf(catalog);
  const resolvedMarkets = knownResolutions(db, input.markets);
  const score = { members, trades, snapshots, marks, resolvedMarkets, groupId, now };

  const quotes = new Map(db.prepare(`
    SELECT o.id, b.quote FROM offers o JOIN beliefs b ON b.id = o.beliefId WHERE o.groupId = ? AND instr(o.id, ':') = 0
  `).all(groupId).map((row) => [String(row.id), String(row.quote)]));
  const cards: RivalryCard[] = [...new Set(trades.map((trade) => trade.cardOfferId))].flatMap((offerId) => {
    const basket = readBasket(db, offerId);
    return basket ? [{ offerId, groupId, quote: quotes.get(offerId) ?? basket.belief.quote, subject: subjectOf(basket) }] : [];
  });
  const participants: CardParticipant[] = trades.map((trade) => ({
    offerId: trade.cardOfferId, groupId, handle: trade.handle, memberName: trade.memberName, role: trade.side,
    amountMicros: trade.spentMicros, currentOrProceedsMicros: trade.currentOrProceedsMicros,
    pnlMicros: trade.currentOrProceedsMicros - trade.spentMicros, closed: trade.closed,
  }));

  return {
    groupId,
    app,
    members,
    openHoldings: positions,
    trades: trades.map(({ cardOfferId: _card, ...trade }) => trade),
    leaderboard: computeLeaderboard(score),
    standings: groupForecastRecord(input).standings,
    allTalk: computeAllTalkBoard(score),
    rivalries: computeRivalries({ cards, participants }),
    recap: buildGroupRecap({ ...score, cards, participants }),
    receipts: receipts?.byGroup(groupId) ?? [],
  };
}
