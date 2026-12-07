// One member's portfolio across every group they're in: their open calls and fades, the cards they could still call,
// what settled, and their rivalries. Every account is built by the same code from the same readers the chat and
// the boards use (readGroupState), so a number on /dashboard is the
// number Bluff says in the group and shows on /g/:groupId. Money is integer micro-USD until the last step, where it's
// rounded to cents exactly the way the boards round it (centsRounded), then sent as a plain number of dollars.
import { config, formatMoney, formatPrice, marksOf, minimumOf, payoff, previewAmount, sizeBasket } from "../basket/index.ts";
import type { Basket, Catalog, EventLeg, Leg, Payoff } from "../basket/index.ts";
import { groupApp, knownResolutions, readGroupState, readTrades, valueLegs } from "../bot/group-state.ts";
import type { GroupState, StateSources } from "../bot/group-state.ts";
import type { ChatMembers } from "../bot/members.ts";
import { isFadeOffer, parentOffer, readBasket } from "../bot/storage.ts";
import type { BotStorage } from "../bot/storage.ts";
import { isDmGroup } from "../bot/transport.ts";
import { legWhat } from "../bot/voice.ts";
import { evaluateBeliefOutcome } from "../social/index.ts";
import { centsRounded, signedMoney } from "../social/voice.ts";
import type { SourceKind } from "../sources/types.ts";
import type { HeldLeg } from "../tracking/holdings.ts";
import type { MarketState } from "../tracking/value.ts";
import type { ChatApp } from "../wallets/identities.ts";
import type { SignerState } from "../wallets/storage.ts";
import { publicNames, publicRivalry, shortHash } from "./public-api.ts";
import type { GroupSource, PublicBoardResponse } from "./public-api.ts";

// The JSON contract, copied verbatim into web/src/public-api.ts: change both together.
export type PnlDirection = "up" | "down" | "flat";

/** A Payoff (basket/payoff.ts) in dollars, rounded to cents. */
export interface PayoffView {
  totalCostUsd: number;
  maxLossUsd: number;
  scenarios: { kind: "against" | "flat" | "thesis_hits"; label: "wrong" | "flat" | "right"; pnlUsd: number; returnPct: number; summary: string }[];
  curve: { kind: "moves"; points: { movePct: number; pnlUsd: number }[] } | { kind: "binary"; rightUsd: number; wrongUsd: number };
}

/** One leg of a card, before anyone's in. */
export interface CardLeg {
  kind: "perp" | "event" | "spot";
  /** "long nvda", "buy jitosol", "yes on nvda closes above $150 on dec 31" */
  label: string;
  /** The perp's Phoenix symbol, the spot token's symbol, or the event's Jupiter market ID. */
  symbol: string;
  side: "long" | "short" | "yes" | "no" | "buy";
  /** Perp leverage (1x by default; > 1x when explicitly chosen on isolated perps). */
  leverage?: number;
  /** What the leg does for the take. */
  reason: string;
}

/** One leg a member holds. */
export interface DashboardLeg extends CardLeg {
  spendUsd: number;
  /** "$142.00" a perp's entry mark, "44¢" an event leg's average price. */
  entryLabel: string;
  /** The mark or mid now, "resolved yes", or "—" when it can't be read this moment. */
  markLabel: string;
  pnlUsd: number;
}

export interface DashboardPosition {
  /** The opening confirmation: what POST /api/dashboard/fold takes as positionId. */
  id: string;
  /** The offer called: the card's, or its fade's or leg's. */
  offerId: string;
  /** The card it's on. */
  cardOfferId: string;
  side: "call" | "fade";
  source: SourceKind;
  groupId: string;
  groupLabel: string;
  quote: string;
  authorName: string;
  openedAt: number;
  amountUsd: number;
  currentValueUsd: number;
  pnlUsd: number;
  pnlPct: number;
  pnlDirection: PnlDirection;
  legs: DashboardLeg[];
  /** The payoff at the amount called; null when the basket can't be sized at it again. */
  payoff: PayoffView | null;
  /** The take's receipt (/r/:receiptId). */
  receiptId: string | null;
  explorerUrl: string | null;
}

export interface DashboardOpenCard {
  offerId: string;
  source: SourceKind;
  groupId: string;
  groupLabel: string;
  quote: string;
  authorName: string;
  legs: CardLeg[];
  minCallUsd: number;
  /** The amount the payoff is shown at: $20, or the minimum rounded up when that's more. */
  previewUsd: number;
  payoff: PayoffView;
  expiresAt: number;
  callersCount: number;
  fadersCount: number;
  receiptId: string | null;
}

export interface DashboardSettledItem {
  id: string;
  /** A basket that closed (folded, or every leg resolved), or a take said with nothing on it that got scored. */
  kind: "position" | "take";
  side: "call" | "fade" | null;
  source: SourceKind;
  groupLabel: string;
  quote: string;
  outcome: "right" | "wrong" | "closed";
  verdictLine: string;
  pnlUsd: number | null;
  pnlDirection: PnlDirection;
  settledAt: number;
  receiptId: string | null;
}

export interface DashboardSummaryResponse {
  mode: "live" | "paper";
  member: {
    displayName: string;
    walletAddress: string | null;
    signer: "none" | "pending" | "active";
    paused: boolean;
    /** USDC in the wallet; null when it can't be read. */
    balanceUsd: number | null;
    connectedSources: SourceKind[];
  };
  metrics: {
    totalDeployedUsd: number;
    /** Cash plus what the open baskets are worth (just the baskets when the balance can't be read). */
    totalEquityUsd: number;
    unrealizedPnlUsd: number;
    realizedPnlUsd: number;
    netPnlUsd: number;
    pnlDirection: PnlDirection;
    openCount: number;
    closedCount: number;
    hitRatePct: number | null;
    beliefsLogged: number;
    allTalkCount: number;
  };
  positions: DashboardPosition[];
  openCards: DashboardOpenCard[];
  settled: DashboardSettledItem[];
  rivalries: PublicBoardResponse["rivalries"];
}

/** Micro-USD as dollars, rounded to the cent the way the boards print it. */
export const usd = (micros: bigint) => Number(centsRounded(micros)) / 1e6;

export const pnlDirection = (micros: bigint): PnlDirection => {
  const shown = centsRounded(micros);
  return shown > 0n ? "up" : shown < 0n ? "down" : "flat";
};

const pct = (pnl: bigint, spent: bigint) => (spent > 0n ? Number((pnl * 10_000n) / spent) / 100 : 0);

export function payoffView(value: Payoff): PayoffView {
  return {
    totalCostUsd: usd(value.totalCostMicros),
    maxLossUsd: usd(value.maxLossMicros),
    scenarios: value.scenarios.map(({ kind, label, pnlMicros, returnPct, summary }) => ({ kind, label, pnlUsd: usd(pnlMicros), returnPct, summary })),
    curve: value.curve.kind === "moves"
      ? { kind: "moves", points: value.curve.points.map(({ movePct, pnlMicros }) => ({ movePct, pnlUsd: usd(pnlMicros) })) }
      : { kind: "binary", rightUsd: usd(value.curve.right), wrongUsd: usd(value.curve.wrong) },
  };
}

/** A card's preview: its least call, the amount its payoff is shown at, and that payoff. */
export function cardPreview(basket: Basket, catalog: Catalog): { minimumMicros: bigint; previewMicros: bigint; payoff: Payoff } {
  const minimumMicros = minimumOf(basket);
  const previewMicros = previewAmount(minimumMicros);
  const sized = sizeBasket(basket, previewMicros);
  if (sized.kind !== "sized") throw new RangeError("A preview is at or above the basket's minimum");
  return { minimumMicros, previewMicros, payoff: payoff(sized.basket, marksOf(catalog)) };
}

const cents = (micros: bigint) => `${(micros + 5_000n) / 10_000n}¢`;

/** A card leg as the dashboard and the arena show it. */
export function cardLeg(leg: Leg): CardLeg {
  if (leg.kind === "perp") {
    const lev = leg.leverage ?? 1;
    return {
      kind: "perp", label: legWhat(leg), symbol: leg.symbol, side: leg.side, leverage: lev,
      reason: lev > 1
        ? `gains as ${leg.symbol.toLowerCase()} ${leg.side === "long" ? "rises" : "falls"}. ${lev}x isolated, so the most it loses is what's in.`
        : `gains as ${leg.symbol.toLowerCase()} ${leg.side === "long" ? "rises" : "falls"}. 1x, so the most it loses is what's in.`,
    };
  }
  if (leg.kind === "spot") {
    return {
      kind: "spot", label: legWhat(leg), symbol: leg.symbol, side: "buy",
      reason: `gains as ${leg.symbol.toLowerCase()} rises. bought spot, so the most it loses is what's in.`,
    };
  }
  const what = leg.description.toLowerCase();
  return {
    kind: "event", label: legWhat(leg), symbol: leg.marketId, side: leg.outcome,
    reason: leg.outcome === "yes" ? `pays $1 a contract if ${what}.` : `pays $1 a contract unless ${what}.`,
  };
}

/** Where a group lives: its chat app, or the arena of public takes (group ID "<source>:arena"). */
export function sourceOf(db: StateSources["db"], groupId: string): SourceKind {
  const app = groupApp(db, groupId);
  if (app) return app;
  // A DM's scope names its app: dm:<app>:<target>.
  const prefix = isDmGroup(groupId) ? groupId.split(":", 3)[1] : groupId.split(":", 1)[0];
  return prefix === "web" || prefix === "x" || prefix === "telegram" || prefix === "imessage" ? prefix : "web";
}

/** Everything a dashboard reads: a group source, and the bot's own offers and calls. */
export interface DashboardSource extends GroupSource {
  storage: Pick<BotStorage, "relatedOffers">;
  calls: Pick<ChatMembers, "holders" | "holdsAny">;
}

/** Who the dashboard is for. */
export interface DashboardMember {
  /** The member's phone handle: their wallet's key, and what their trades are under. */
  handle: string;
  /** Every chat identity of theirs, the phone itself (their iMessage handle) included. */
  chatHandles: readonly { app: ChatApp; handle: string }[];
  displayName: string;
  walletAddress: string | null;
  signer: SignerState;
  paused: boolean;
  balanceMicros: bigint | null;
  /** Groups to read even with nothing in them yet (the chats they're seen in). */
  groupIds: readonly string[];
}

const nowOf = (source: GroupSource) => (source.now ?? Date.now)();

/** The take behind a card: its words, who said them, and its receipt. */
function takeOf(source: GroupSource, cardOfferId: string): { quote: string; memberId: string; beliefId: string } | undefined {
  const row = source.db.prepare(`
    SELECT b.id, b.quote, b.memberId FROM offers o JOIN beliefs b ON b.id = o.beliefId WHERE o.id = ?
  `).get(cardOfferId);
  return row ? { quote: String(row.quote), memberId: String(row.memberId), beliefId: String(row.id) } : undefined;
}

export function buildDashboard(
  source: DashboardSource, member: DashboardMember, mode: DashboardSummaryResponse["mode"],
): DashboardSummaryResponse {
  const { db } = source;
  const now = nowOf(source);
  const catalog = source.catalog.forTime(now);
  const markets = source.markets?.();
  const sources: StateSources = { db, members: source.members, catalog, now, execution: source.execution, markets, identities: source.identities };
  const me = member.handle;
  const chatHandles = new Set([me, ...member.chatHandles.map(({ handle }) => handle)]);
  const traded = readTrades(sources).filter((trade) => trade.handle === me).map((trade) => trade.groupId);
  const groupIds = [...new Set([...member.groupIds, ...traded])];
  const states = groupIds.map((groupId) => readGroupState({ ...sources, groupId, social: source.social, receipts: source.receipts }));

  const resolved = knownResolutions(db, markets);
  const resolvedStates = new Map<string, MarketState>([...resolved].map(([id, result]) => [id, { kind: "resolved", result }]));
  const perps = new Map(catalog.perps.map((market) => [market.symbol, market]));
  const label = (state: GroupState) => source.groupLabel?.(state.groupId)
    ?? (isDmGroup(state.groupId) ? "1:1 with focal" : state.app ? `${state.app} group` : "the arena");
  const receiptOf = (beliefId: string | undefined) => {
    const receipt = beliefId === undefined ? undefined : source.receipts.get(beliefId);
    return receipt ? { receiptId: shortHash(receipt), explorerUrl: receipt.explorerUrl } : { receiptId: null, explorerUrl: null };
  };
  const confirmation = db.prepare("SELECT amount_micros, confirmed_at FROM money_confirmations WHERE id = ?");
  confirmation.setReadBigInts(true);

  function heldLeg(leg: HeldLeg, basket: Basket): DashboardLeg {
    const worth = valueLegs([leg], { catalog, markets: new Map([...markets ?? [], ...resolvedStates]) });
    if (leg.kind === "perp") {
      const offered = basket.legs.find((candidate) => candidate.kind === "perp" && candidate.symbol === leg.symbol);
      const mark = perps.get(leg.symbol)?.mark ?? null;
      return {
        ...(offered ? cardLeg(offered) : { kind: "perp", label: `${leg.side} ${leg.symbol.toLowerCase()}`, symbol: leg.symbol, side: leg.side, reason: "" }),
        spendUsd: usd(leg.collateral), entryLabel: formatMoney(leg.entry), markLabel: mark && mark > 0n ? formatMoney(mark) : "—",
        pnlUsd: usd((worth ?? leg.collateral) - leg.collateral),
      };
    }
    if (leg.kind === "spot") {
      const offered = basket.legs.find((candidate) => candidate.kind === "spot" && candidate.mint === leg.mint);
      const price = catalog.spots?.find((market) => market.mint === leg.mint)?.priceMicros ?? null;
      return {
        ...(offered ? cardLeg(offered) : { kind: "spot", label: `buy ${leg.symbol.toLowerCase()}`, symbol: leg.symbol, side: "buy", reason: "" }),
        spendUsd: usd(leg.usdcMicros), entryLabel: formatPrice(leg.entry), markLabel: price && price > 0n ? formatPrice(price) : "—",
        pnlUsd: usd((worth ?? leg.usdcMicros) - leg.usdcMicros),
      };
    }
    const offered = basket.legs.find((candidate): candidate is EventLeg => candidate.kind === "event" && candidate.marketId === leg.marketId);
    const result = resolved.get(leg.marketId);
    const quote = catalog.events.find((market) => market.marketId === leg.marketId);
    const bid = quote && (leg.outcome === "yes" ? quote.sellYesPriceUsd : quote.sellNoPriceUsd);
    const ask = quote && (leg.outcome === "yes" ? quote.buyYesPriceUsd : quote.buyNoPriceUsd);
    const scale = config.event.contractScale;
    return {
      ...(offered ? cardLeg(offered) : { kind: "event", label: `${leg.outcome} on ${leg.marketId}`, symbol: leg.marketId, side: leg.outcome, reason: "" }),
      spendUsd: usd(leg.deposit),
      entryLabel: leg.contractsMicro > 0n ? cents(leg.deposit * scale / leg.contractsMicro) : "—",
      markLabel: result ? `resolved ${result}` : bid && ask ? cents((bid + ask) / 2n) : "—",
      pnlUsd: usd((worth ?? leg.deposit) - leg.deposit),
    };
  }

  const positions: DashboardPosition[] = [];
  const settled: DashboardSettledItem[] = [];
  const openCards: DashboardOpenCard[] = [];
  const rivalries: PublicBoardResponse["rivalries"] = [];
  let unrealized = 0n;
  let realized = 0n;
  let deployed = 0n;
  let openValue = 0n;
  let beliefsLogged = 0;
  let beliefsScored = 0;
  let beliefsRight = 0;
  let allTalkCount = 0;
  const marks = marksOf(catalog);

  for (const state of states) {
    const groupLabel = label(state);
    const sourceKind = sourceOf(db, state.groupId);
    const name = publicNames(source, state);
    const settledOffers = new Set(state.openHoldings.filter((position) => position.settled).map((position) => position.offerId));

    for (const position of state.openHoldings) {
      if (position.handle !== me || position.settled) continue;
      const value = position.valueMicros ?? position.spentMicros;
      const pnl = value - position.spentMicros;
      const take = takeOf(source, position.cardOfferId);
      const opened = confirmation.get(position.confirmationId);
      const amount = opened ? BigInt(opened.amount_micros as bigint) : position.spentMicros;
      const sized = sizeBasket(position.basket, amount);
      deployed += position.spentMicros;
      openValue += value;
      positions.push({
        id: String(position.confirmationId), offerId: position.offerId, cardOfferId: position.cardOfferId, side: position.side,
        source: sourceKind, groupId: state.groupId, groupLabel, quote: take?.quote ?? position.basket.belief.quote,
        authorName: name(take?.memberId ?? position.basket.belief.memberId),
        openedAt: opened ? Number(opened.confirmed_at as bigint) : position.basket.offeredAt,
        amountUsd: usd(position.spentMicros), currentValueUsd: usd(value), pnlUsd: usd(pnl), pnlPct: pct(pnl, position.spentMicros),
        pnlDirection: pnlDirection(pnl), legs: position.legs.map((leg) => heldLeg(leg, position.basket)),
        payoff: sized.kind === "sized" ? payoffView(payoff(sized.basket, marks)) : null,
        ...receiptOf(take?.beliefId),
      });
    }

    for (const trade of state.trades) {
      if (trade.handle !== me) continue;
      const pnl = trade.currentOrProceedsMicros - trade.spentMicros;
      if (!trade.closed) {
        unrealized += pnl;
        continue;
      }
      realized += pnl;
      const byResolution = settledOffers.has(trade.offerId);
      const take = takeOf(source, parentOffer(db, trade.offerId) ?? trade.offerId);
      const outcome = !byResolution ? "closed" : pnl > 0n ? "right" : pnl < 0n ? "wrong" : "closed";
      settled.push({
        id: `${trade.offerId}:${trade.at}`, kind: "position", side: trade.side, source: sourceKind, groupLabel,
        quote: take?.quote ?? trade.subject, outcome,
        verdictLine: byResolution
          ? `resolved. ${outcome === "right" ? "called it" : outcome === "wrong" ? "wrong side" : "even"}, ${signedMoney(pnl)}.`
          : `folded at ${signedMoney(pnl)}.`,
        pnlUsd: usd(pnl), pnlDirection: pnlDirection(pnl), settledAt: trade.at, receiptId: receiptOf(take?.beliefId).receiptId,
      });
    }

    const row = state.leaderboard.find((candidate) => candidate.handle === me);
    if (row) {
      beliefsLogged += row.beliefsLogged;
      beliefsScored += row.beliefsScored;
      beliefsRight += row.beliefsRight;
    }
    const phone = (handle: string) => (state.app && source.identities?.member(state.app, handle)) || handle;
    // A scored take's verdict is the receipt check Bluff posted on it, when and as it said it; else the plain line, as of now.
    const roasts = new Map((source.social?.recentRoasts(state.groupId, 1_000) ?? []).map((roast) => [roast.beliefId, roast]));
    for (const snap of source.social?.snapshotsForGroup(state.groupId) ?? []) {
      if (phone(snap.memberId) !== me && !chatHandles.has(snap.memberId)) continue;
      if (snap.called) continue;
      allTalkCount++;
      const verdict = evaluateBeliefOutcome(snap, marks, resolved, now);
      if (!verdict?.scored) continue;
      const roast = roasts.get(snap.beliefId);
      settled.push({
        id: `take:${snap.beliefId}`, kind: "take", side: null, source: sourceKind, groupLabel, quote: snap.quote,
        outcome: verdict.right ? "right" : "wrong",
        verdictLine: roast?.text ?? (verdict.right ? "right, tracked on paper." : "wrong, unfunded."),
        pnlUsd: null, pnlDirection: "flat", settledAt: roast?.postedAt ?? Math.min(now, snap.deadlineAt),
        receiptId: receiptOf(snap.beliefId).receiptId,
      });
    }

    for (const rivalry of state.rivalries) {
      if ([...rivalry.callers, ...rivalry.faders].some((participant) => participant.handle === me)) rivalries.push(publicRivalry(rivalry, name));
    }

    // Every card still live in the group that the member isn't in: tailing is anyone's.
    const cards = db.prepare(`
      SELECT id, offeredAt FROM offers WHERE groupId = ? AND instr(id, ':') = 0 AND status != 'ignored' AND messageId IS NOT NULL
        AND offeredAt > ? ORDER BY offeredAt DESC, rowid DESC
    `).all(state.groupId, now - config.offerLifetimeMs);
    for (const card of cards) {
      const offerId = String(card.id);
      const related = source.storage.relatedOffers(offerId);
      if (source.calls.holdsAny(related, me)) continue;
      const basket = readBasket(db, offerId);
      const take = takeOf(source, offerId);
      if (!basket || !take) continue;
      const preview = cardPreview(basket, catalog);
      openCards.push({
        offerId, source: sourceKind, groupId: state.groupId, groupLabel, quote: take.quote, authorName: name(take.memberId),
        legs: basket.legs.map(cardLeg), minCallUsd: usd(preview.minimumMicros), previewUsd: usd(preview.previewMicros),
        payoff: payoffView(preview.payoff), expiresAt: Number(card.offeredAt) + config.offerLifetimeMs,
        callersCount: source.calls.holders(related.filter((id) => !isFadeOffer(id))).length,
        fadersCount: source.calls.holders(related.filter(isFadeOffer)).length,
        receiptId: receiptOf(take.beliefId).receiptId,
      });
    }
  }

  const net = unrealized + realized;
  // Where they're connected: the chats they're in, and any identity bound to them (a phone is its own, so it's left out).
  const connected = new Set<SourceKind>(member.chatHandles.filter(({ handle }) => handle !== me).map(({ app }) => app));
  for (const state of states) connected.add(sourceOf(db, state.groupId));
  return {
    mode,
    member: {
      displayName: member.displayName, walletAddress: member.walletAddress,
      signer: member.signer === "mismatch" ? "pending" : member.signer, paused: member.paused,
      balanceUsd: member.balanceMicros === null ? null : usd(member.balanceMicros), connectedSources: [...connected].sort(),
    },
    metrics: {
      totalDeployedUsd: usd(deployed), totalEquityUsd: usd((member.balanceMicros ?? 0n) + openValue),
      unrealizedPnlUsd: usd(unrealized), realizedPnlUsd: usd(realized), netPnlUsd: usd(net), pnlDirection: pnlDirection(net),
      openCount: positions.length, closedCount: settled.filter((item) => item.kind === "position").length,
      hitRatePct: beliefsScored === 0 ? null : Math.floor((beliefsRight * 100) / beliefsScored), beliefsLogged, allTalkCount,
    },
    positions: positions.sort((a, b) => b.openedAt - a.openedAt),
    openCards,
    settled: settled.sort((a, b) => b.settledAt - a.settledAt),
    rivalries,
  };
}
