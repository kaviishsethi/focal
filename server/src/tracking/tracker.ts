// Tracking: Bluff posts in the group how members' baskets are doing.
//
// - A move: a basket's value is 10% or more of what went in away from its reference, and its last
//   update was a day or more ago, or it never had one. The reference starts at what went in, its open
//   event legs at what they're worth when the basket is first valued (the spread and fee paid to get
//   in aren't a move), and is its value at each update after.
// - A resolution: an event leg's market resolved, win or lose. Said once, whenever the last update was.
// - Quiet hours: nothing from 11pm to 9am on this Mac's clock. What's due waits, and is judged again
//   at 9am on the prices then.
//
// Each minute it values every held basket from the cached Phoenix marks and one Jupiter read per
// event market still unresolved in a held basket, an open event leg at its side's mid. A basket it
// can't value (a stale mark, a closed but unresolved market, a side without both a bid and an ask) is
// skipped that tick. Each card gets one message a tick, its tailers and its faders together (a fade or
// one leg of a card is a variant of it), as a reply to the card through the chat loop's pacing. A
// move's percent is the ticker's own (its entry mark to the mark now), so a short's gain is never
// said as the ticker rising; a bet's is its card side's value.
//
// Never twice: an update is recorded (new reference, when, the resolution said) before it's sent, so
// a restart can't send it again, and a failed or ambiguous send is logged and never retried.
//
// With the social game on, each tick also judges logged beliefs (social/accountability.ts): a roast
// that's due is recorded, then posted as a reply to the take, at most one a group a tick. A traded
// belief whose basket just got its move or resolution said this tick is recorded but not posted: the
// update already said it, and posting it later would say it twice. A price take whose basket still
// holds an open event leg beside its perp gets the move and the basket so far, never a verdict. Roasts
// wait out quiet hours like everything else.
//
// A member's 1:1 chat with Bluff (isDmGroup) never gets an update: Bluff only answers there. Its baskets are valued
// like any other, and its takes are never logged for the game, so nothing there is roasted or graded either.
import type { DatabaseSync } from "node:sqlite";
import type { Catalog, EventLeg, PerpMarket, SpotMarket } from "../basket/index.ts";
import { cleanChatText } from "../basket/render.ts";
import { groupApp, groupForecastRecord, knownResolutions, readTrades } from "../bot/group-state.ts";
import { findDueRoasts } from "../social/index.ts";
import type { FrozenForecast, SocialStorage } from "../social/index.ts";
import { paperLabel, paperTable } from "../bot/executor.ts";
import type { ChatMembers } from "../bot/members.ts";
import { isFadeOffer, parentOffer } from "../bot/storage.ts";
import { isDmGroup } from "../bot/transport.ts";
import { atomically, ExecutionStorage } from "../execution/storage.ts";
import type { EventVenue } from "../venues/event-venue.ts";
import type { ChatApp } from "../wallets/identities.ts";
import { groupBy, openHoldings, spendOf } from "./holdings.ts";
import type { HeldEvent, HeldPerp, HeldSpot, Holding } from "./holdings.ts";
import {
  deliverDueDigests, deliverDueVerdicts, ForecastDelivery, formatStandingsBoard,
  oneStoredLoss, utcDayStart, utcPeriod, verdictText,
} from "./standings.ts";
import type { DeliveryPoster } from "./standings.ts";
import { eventValue, perpValue, spotValue } from "./value.ts";
import type { MarketState } from "./value.ts";
import { basketSubject, moveLine, resolutionLine, resolutionPhrase } from "./voice.ts";
import type { Move, Subject } from "./voice.ts";

const day = 24 * 60 * 60_000;
/** A seeded basket's `updated_at`: no update has been said. */
const neverUpdated = 0;
export const trackingConfig = {
  tickMs: 60_000,
  /** A move is due at this share of what went in, in basis points. */
  moveBps: 1_000n,
  minimumGapMs: day,
  quiet: { fromHour: 23, untilHour: 9 },
} as const;

/** A chat loop as tracking posts through it (ChatLoop.update). */
export interface Poster {
  readonly stopped: boolean;
  update(groupId: string, replyTo: string, text: string): Promise<boolean>;
  /** A line Bluff starts in the group, a reply when `replyTo` is given; resolves to its message ID once posted. */
  announce?(groupId: string, text: string, replyTo?: string): Promise<string | undefined>;
  /** For the frozen-call outbox: throws its typed ChatSendError, so only a proved miss is tried again. */
  deliver?(groupId: string, text: string, options: { replyTo?: string; topicId?: number }): Promise<string>;
}

export interface TrackerQuotes {
  /** Phoenix perps with a fresh mark. */
  perps(now: number): readonly PerpMarket[];
  /** Spot tokens with their prices (unpriced when stale); absent where no spot venue is wired. */
  spots?(now: number): readonly SpotMarket[];
  market(marketId: string): Promise<MarketState>;
}

/**
 * The live catalog's Phoenix marks (refreshed every 15 s), its spot prices, and the event venue's market reads, through
 * its rate limit.
 */
export function liveQuotes(
  catalog: { forTime(now: number): Pick<Catalog, "perps" | "spots"> },
  events: Pick<EventVenue, "marketState">,
): TrackerQuotes {
  return {
    perps: (now) => catalog.forTime(now).perps,
    spots: (now) => catalog.forTime(now).spots ?? [],
    market: (marketId) => events.marketState(marketId, Date.now()),
  };
}

export interface TrackerDeps {
  db: DatabaseSync;
  members: Pick<ChatMembers, "names" | "list">;
  quotes: TrackerQuotes;
  /** The loop posting in this app's groups, if it's on. */
  posters(app: ChatApp): Poster | undefined;
  logger: Pick<Console, "warn">;
  /** The social game's tables: with them, due roasts are posted. */
  social?: SocialStorage;
  boardUrl?: (groupId: string) => string | undefined;
  /** Telegram, or the demo's own simulated chat: the only places a frozen call is graded. */
  forecastScope?: "telegram" | "demo";
  /** The demo sandbox runs at any hour: no quiet hours. Off in production. */
  ignoreQuietHours?: boolean;
  /** The clock a check reads; the demo sandbox moves its own forward. Defaults to Date.now. */
  now?: () => number;
  /** The demo's resolution clock, separate from the clock used to value simulated baskets. */
  forecastNow?: () => number;
}

/** 11pm to 9am on this Mac's clock. */
export function isQuiet(at: number): boolean {
  const hour = new Date(at).getHours();
  return hour >= trackingConfig.quiet.fromHour || hour < trackingConfig.quiet.untilHour;
}

/** What got a move or resolution update this tick: belief IDs, and (group, member, ticker) keys. */
interface Updated {
  beliefs: Set<string>;
  subjects: Set<string>;
}

const subjectKey = (groupId: string, handle: string, symbol: string) => `${groupId}\u0000${handle}\u0000${cleanChatText(symbol)}`;

interface Valued {
  holding: Holding;
  value: bigint;
  /** What its open event legs are worth less what went into them. */
  eventGap: bigint;
  /** The leg whose market resolved this tick and hasn't been said. */
  resolved?: { leg: HeldEvent; won: boolean; value: bigint };
}

export function createTracker({
  db, members, quotes, posters, logger, social, boardUrl, forecastScope, ignoreQuietHours = false, now = Date.now, forecastNow = now,
}: TrackerDeps) {
  const quiet = (at: number) => !ignoreQuietHours && isQuiet(at);
  const frozen = forecastScope === undefined ? undefined : social;
  // Constructing the outbox recovers any send a stopped process left in flight as ambiguous, before a tick.
  const delivery = frozen ? new ForecastDelivery(db) : undefined;
  const frozenCall = (beliefId: string): boolean => {
    if (!frozen) return false;
    try {
      return frozen.forecast(beliefId) !== undefined || frozen.verdict(beliefId) !== undefined;
    } catch {
      return false;
    }
  };
  const execution = new ExecutionStorage(db);
  paperTable(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS basket_tracking (
      confirmation_id INTEGER PRIMARY KEY, in_micros INTEGER NOT NULL, reference_micros INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS basket_resolutions (
      confirmation_id INTEGER NOT NULL, market_id TEXT NOT NULL, won INTEGER NOT NULL CHECK (won IN (0, 1)),
      said_at INTEGER NOT NULL, PRIMARY KEY (confirmation_id, market_id)
    ) STRICT;
  `);

  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;

  function tracked(confirmationId: number): { inMicros: bigint; reference: bigint; updatedAt: number } | undefined {
    const select = db.prepare("SELECT in_micros, reference_micros, updated_at FROM basket_tracking WHERE confirmation_id = ?");
    select.setReadBigInts(true);
    const row = select.get(confirmationId);
    return row && { inMicros: row.in_micros as bigint, reference: row.reference_micros as bigint, updatedAt: Number(row.updated_at) };
  }

  function said(): Map<number, Map<string, boolean>> {
    const said = new Map<number, Map<string, boolean>>();
    for (const row of db.prepare("SELECT confirmation_id, market_id, won FROM basket_resolutions").all()) {
      const id = Number(row.confirmation_id);
      said.set(id, (said.get(id) ?? new Map()).set(String(row.market_id), row.won === 1));
    }
    return said;
  }

  /** Records an update for these baskets, and the resolution it says, in one write. */
  function record(valued: readonly Valued[], at: number): void {
    atomically(db, () => {
      for (const { holding, value, resolved } of valued) {
        db.prepare(`
          INSERT INTO basket_tracking (confirmation_id, in_micros, reference_micros, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT DO UPDATE SET in_micros = excluded.in_micros, reference_micros = excluded.reference_micros,
            updated_at = excluded.updated_at
        `).run(holding.confirmationId, holding.amountMicros, value, at);
        if (resolved) {
          db.prepare("INSERT INTO basket_resolutions (confirmation_id, market_id, won, said_at) VALUES (?, ?, ?, ?)")
            .run(holding.confirmationId, resolved.leg.marketId, resolved.won ? 1 : 0, at);
        }
      }
    });
  }

  /** A basket first valued: its reference starts there for its open event legs. Not an update. */
  function seed({ holding, eventGap }: Valued): void {
    if (tracked(holding.confirmationId)) return;
    db.prepare("INSERT INTO basket_tracking (confirmation_id, in_micros, reference_micros, updated_at) VALUES (?, ?, ?, ?)")
      .run(holding.confirmationId, holding.amountMicros, holding.amountMicros + eventGap, neverUpdated);
  }

  /** A basket's worth now, or undefined when any leg can't be valued. */
  function value(holding: Holding, perps: ReadonlyMap<string, PerpMarket>, spots: ReadonlyMap<string, SpotMarket>,
    markets: ReadonlyMap<string, MarketState>, already: ReadonlyMap<string, boolean> | undefined): Valued | undefined {
    let total = 0n;
    let eventGap = 0n;
    let resolved: Valued["resolved"];
    for (const leg of holding.legs) {
      let worth: bigint | undefined;
      if (leg.kind === "perp") {
        worth = perpValue(leg, perps.get(leg.symbol));
      } else if (leg.kind === "spot") {
        worth = spotValue(leg, spots.get(leg.mint));
      } else {
        const won = already?.get(leg.marketId);
        const state: MarketState = won === undefined
          ? markets.get(leg.marketId) ?? { kind: "unknown" }
          : { kind: "resolved", result: won === (leg.outcome === "yes") ? "yes" : "no" };
        worth = eventValue(leg, state);
        if (state.kind === "open" && worth !== undefined) eventGap += worth - leg.deposit;
        if (won === undefined && state.kind === "resolved" && worth !== undefined && !resolved) {
          resolved = { leg, won: state.result === leg.outcome, value: worth };
        }
      }
      if (worth === undefined) return undefined;
      total += worth;
    }
    return { holding, value: total, eventGap, resolved };
  }

  function moveDue({ holding, value }: Valued, at: number): boolean {
    const row = tracked(holding.confirmationId);
    if (row && at - row.updatedAt < trackingConfig.minimumGapMs) return false;
    // A leg that filled after the last update moves the reference by what it put in, not by a move.
    const reference = row ? row.reference + holding.amountMicros - row.inMicros : holding.amountMicros;
    const change = value > reference ? value - reference : reference - value;
    return change * 10_000n >= holding.amountMicros * trackingConfig.moveBps;
  }

  /**
   * What a move's percent measures. A ticker: its mark from the entry of the card side's perp (the
   * member's own for one member) to now. A bet held on both sides: the card side's value, since
   * callers and faders together would cancel. Undefined: the baskets' value together.
   */
  function moveOf(subject: Subject, valued: readonly Valued[], perps: ReadonlyMap<string, PerpMarket>,
    spots: ReadonlyMap<string, SpotMarket>): Move | undefined {
    const side = valued.filter(({ holding }) => !isFadeOffer(holding.offerId));
    if ("ticker" in subject) {
      for (const { holding } of [...side, ...valued]) {
        const leg = holding.legs.find((held): held is HeldPerp | HeldSpot => held.kind !== "event");
        const mark = leg?.kind === "perp" ? perps.get(leg.symbol)?.mark : leg && spots.get(leg.mint)?.priceMicros;
        if (leg && leg.entry > 0n && mark !== undefined && mark !== null && mark > 0n) return { entry: leg.entry, current: mark };
      }
      return undefined;
    }
    if (!side.length || side.length === valued.length) return undefined;
    return {
      entry: side.reduce((sum, { holding }) => sum + holding.amountMicros, 0n),
      current: side.reduce((sum, { value }) => sum + value, 0n),
    };
  }

  /** The card's message: its resolution if one is due, else its moves. Undefined when nothing is due. */
  function message(card: readonly Valued[], at: number, perps: ReadonlyMap<string, PerpMarket>,
    spots: ReadonlyMap<string, SpotMarket>): { text: string; valued: Valued[] } | undefined {
    // The card's own side names it: a fade's basket is the card's other side.
    const first = (card.find(({ holding }) => !isFadeOffer(holding.offerId)) ?? card[0]!).holding;
    const nameOf = members.names(first.app, first.groupId);
    const name = (holding: Holding) => nameOf(holding.handle);
    const resolving = card.find((valued) => valued.resolved)?.resolved;
    let text: string;
    let valued: Valued[];
    if (resolving) {
      valued = card.filter((v) => v.resolved?.leg.marketId === resolving.leg.marketId);
      const leg = first.basket.legs.find((l): l is EventLeg => l.kind === "event" && l.marketId === resolving.leg.marketId);
      const result = resolving.won === (resolving.leg.outcome === "yes") ? "yes" : "no";
      const phrase = leg ? resolutionPhrase(leg, result) : `it resolved ${result}`;
      text = resolutionLine(phrase, resolving.won, valued.map(({ holding, resolved }) => ({
        name: name(holding), inMicros: spendOf(resolved!.leg), valueMicros: resolved!.value,
      })));
    } else {
      valued = card.filter((v) => moveDue(v, at));
      if (!valued.length) return undefined;
      const subject = basketSubject(first.basket);
      text = moveLine(subject, valued.map(({ holding, value }) => ({
        name: name(holding), inMicros: holding.amountMicros, valueMicros: value,
      })), moveOf(subject, valued, perps, spots));
    }
    return { text: first.mode === "paper" ? `${text}\n${paperLabel}` : text, valued };
  }

  /** A running chat loop for the group, or undefined. */
  function posterFor(app: string | undefined): Poster | undefined {
    const poster = app === undefined ? undefined : posters(app as ChatApp);
    return poster && !poster.stopped && !stopped ? poster : undefined;
  }

  /** Posts a line Bluff starts; resolves to its message ID when the poster can say it. */
  async function announce(poster: Poster, groupId: string, text: string, replyTo: string | undefined): Promise<string | undefined> {
    if (poster.announce) return poster.announce(groupId, text, replyTo);
    if (replyTo !== undefined) await poster.update(groupId, replyTo, text);
    return undefined;
  }

  /**
   * Due roasts, recorded before they're posted, one a group a tick, each a reply to the take. A traded
   * one whose basket's update went out this tick (`updated`) is recorded and not posted.
   */
  function roast(at: number, perps: readonly PerpMarket[], markets: ReadonlyMap<string, MarketState>,
    resolved: ReadonlyMap<string, "yes" | "no">, updated: Updated, holdings: readonly Holding[]): void {
    if (!social) return;
    // A frozen call gets the receipts board's verdict, never the older roast on top of it.
    const due = social.unroastedDueSnapshots(at).filter((snap) => !frozenCall(snap.beliefId)
      && !(forecastScope === "telegram" && groupApp(db, snap.groupId) === "telegram"));
    if (!due.length) return;
    const marks = new Map(perps.flatMap((market) => (market.mark !== null && market.mark > 0n ? [[market.symbol, market.mark] as const] : [])));
    const catalog = { asOf: at, instruments: [], perps, events: [] };
    const trades = readTrades({ db, members, catalog, now: at, execution, markets });
    // A perp beside an event leg still open: the basket's money isn't a result yet, whatever the ticker did.
    const openEventLegs = new Set(holdings.flatMap((holding) => holding.legs.some((leg) => leg.kind === "perp")
      && holding.legs.some((leg) => leg.kind === "event" && !resolved.has(leg.marketId)) ? [holding.offerId] : []));
    // Each group's roasts with that group's names.
    const roasts = [...groupBy(due, (snap) => snap.groupId)].flatMap(([groupId, snaps]) => {
      const nameOf = members.names(groupApp(db, groupId), groupId);
      const named = [...new Set(snaps.map((snap) => snap.memberId))].map((handle) => ({ handle, name: nameOf(handle) }));
      return findDueRoasts({
        storage: { unroastedDueSnapshots: () => snaps }, members: named, trades, marks, resolvedMarkets: resolved, now: at, openEventLegs,
      });
    });
    const said = new Set<string>();
    for (const event of roasts) {
      if (event.traded && (updated.beliefs.has(event.beliefId)
        || updated.subjects.has(subjectKey(event.groupId, event.memberId, event.symbolOrClaim)))) {
        social.recordRoast({
          beliefId: event.beliefId, groupId: event.groupId, right: event.right, movePct: event.movePct, text: event.text, postedAt: at,
        });
        continue;
      }
      if (said.has(event.groupId)) continue;
      const poster = posterFor(groupApp(db, event.groupId));
      if (!poster) continue;
      said.add(event.groupId);
      // Money said on paper says so, like the move and resolution lines.
      const text = event.traded && event.pnlMicros !== null && event.paper ? `${event.text}\n${paperLabel}` : event.text;
      if (!social.recordRoast({
        beliefId: event.beliefId, groupId: event.groupId, right: event.right, movePct: event.movePct, text, postedAt: at,
      })) continue;
      const take = db.prepare("SELECT json_extract(messageIds, '$[0]') AS messageId FROM beliefs WHERE id = ?").get(event.beliefId);
      const replyTo = take?.messageId === null || take?.messageId === undefined ? undefined : String(take.messageId);
      void announce(poster, event.groupId, text, replyTo).catch(() => logger.warn("roast not sent", { groupId: event.groupId }));
    }
  }

  /** Only a poster that preserves the reply and reports typed failures can deliver a verdict. */
  function deliveryPosterFor(app: string | undefined): DeliveryPoster | undefined {
    const poster = posterFor(app);
    return poster?.deliver ? { stopped: poster.stopped, deliver: poster.deliver.bind(poster) } : undefined;
  }

  /**
   * Grades every frozen call whose cutoff has passed and whose market now has an official result.
   * The verdict is persisted here, before quiet hours or any send can matter; the outbox line follows.
   */
  function gradeForecasts(pending: readonly FrozenForecast[], markets: ReadonlyMap<string, MarketState>, at: number): void {
    if (!frozen || !delivery) return;
    for (const call of pending) {
      if (!(call.cutoffAt <= at)) continue;
      const market = markets.get(call.marketId);
      if (!market || market.kind !== "resolved") continue;
      try {
        atomically(db, () => {
          if (!frozen.recordVerdict(call.beliefId, market.result, at)) return;
          const verdict = frozen.verdict(call.beliefId);
          if (!verdict) throw new Error("Recorded forecast verdict is missing");
          const nameOf = members.names(groupApp(db, call.groupId), call.groupId);
          delivery.enqueueVerdict(verdict, verdictText({ ...verdict, memberName: nameOf(call.memberId) }, verdict.result), at);
        });
      } catch {
        logger.warn("frozen call grading failed", { groupId: call.groupId, beliefId: call.beliefId });
      }
    }
  }

  /**
   * One receipts board per group per UTC day, only when a call was graded that day. A missed day is
   * skipped, never replayed. Rank movements compare against the last board that actually posted.
   */
  async function updateStandings(at: number): Promise<void> {
    if (!frozen || !delivery) return;
    const period = utcPeriod(at);
    const dayStart = utcDayStart(at);
    const groups = db.prepare("SELECT DISTINCT group_id FROM belief_snapshots").all();
    for (const row of groups) {
      const groupId = String(row.group_id);
      const app = groupApp(db, groupId);
      if (forecastScope === "telegram" && app !== "telegram") continue;
      if (forecastScope === "demo" && app !== "telegram" && app !== "imessage") continue;
      const { standings: rows, verdicts } = groupForecastRecord({ db, groupId, social: frozen, members });
      const fresh = verdicts.filter((verdict) => verdict.gradedAt >= dayStart);
      if (!fresh.length) continue;
      const nameOf = members.names(app, groupId);
      const line = formatStandingsBoard(rows, {
        movements: delivery.previousRanks(groupId), loss: oneStoredLoss(fresh, nameOf), boardUrl: boardUrl?.(groupId),
      });
      delivery.enqueueDigest(groupId, period, line, rows.map((standingsRow) => standingsRow.handle), at);
    }
    await deliverDueDigests(delivery, period, deliveryPosterFor, logger, at);
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    const game = Boolean(social);
    const atStart = now();
    const forecastStarted = forecastNow();
    const quietNow = quiet(atStart);
    // Quiet hours stop talk, never a grade: frozen calls still settle on the market's own result.
    let pending: FrozenForecast[] = [];
    if (frozen) {
      try {
        pending = frozen.pendingForecasts();
      } catch {
        logger.warn("frozen calls unavailable");
      }
    }
    const holdings = quietNow ? []
      : openHoldings(db, execution).filter((holding) => posters(holding.app) && !posters(holding.app)!.stopped);
    if (!holdings.length && !game && !pending.length) return;
    const resolutions = quietNow ? new Map<number, Map<string, boolean>>() : said();
    // Only markets still unresolved in a held basket are read, and the markets logged beliefs wait on.
    const marketIds = new Set(holdings.flatMap((holding) => holding.legs.flatMap((leg) =>
      leg.kind === "event" && !resolutions.get(holding.confirmationId)?.has(leg.marketId) ? [leg.marketId] : [])));
    const known = game ? knownResolutions(db) : new Map<string, "yes" | "no">();
    if (!quietNow) {
      for (const snap of social?.unroastedDueSnapshots(atStart) ?? []) {
        if (forecastScope === "telegram" && groupApp(db, snap.groupId) === "telegram") continue;
        if (!frozenCall(snap.beliefId) && snap.kind === "event" && snap.marketId !== null && !known.has(snap.marketId)) {
          marketIds.add(snap.marketId);
        }
      }
    }
    for (const call of pending) if (call.cutoffAt <= forecastStarted) marketIds.add(call.marketId);
    const markets = new Map<string, MarketState>();
    for (const marketId of marketIds) {
      markets.set(marketId, await quotes.market(marketId));
      if (stopped) return;
    }
    const at = now();
    const gradedAt = forecastNow();
    // Persist the grade before a quiet hour or a send can stand in its way.
    gradeForecasts(pending, markets, gradedAt);
    if (quiet(at)) return;
    const perpList = quotes.perps(at);
    const perps = new Map(perpList.map((market) => [market.symbol, market]));
    const spots = new Map((quotes.spots?.(at) ?? []).map((market) => [market.mint, market]));
    const valued = holdings.flatMap((holding) => value(holding, perps, spots, markets, resolutions.get(holding.confirmationId)) ?? []);
    for (const basket of valued) seed(basket);
    // A fade and a one-leg call are variants of their card: one message for the whole card.
    const cards = groupBy(valued, ({ holding }) => `${holding.mode}:${parentOffer(db, holding.offerId) ?? holding.offerId}`);
    const updated: Updated = { beliefs: new Set(), subjects: new Set() };
    for (const card of cards.values()) {
      const { groupId, cardId, offerId, app } = card[0]!.holding;
      if (isDmGroup(groupId)) continue;
      const poster = posters(app);
      const due = message(card, at, perps, spots);
      if (!due || !poster || poster.stopped || stopped) continue;
      record(due.valued, at);
      for (const { holding } of due.valued) {
        updated.beliefs.add(holding.basket.belief.id);
        for (const leg of holding.legs) {
          if (leg.kind !== "event") updated.subjects.add(subjectKey(groupId, holding.handle, leg.symbol));
        }
      }
      void poster.update(groupId, cardId, due.text).then((sent) => {
        if (!sent) logger.warn("tracking update not sent", { groupId, offerId });
      });
    }
    if (stopped) return;
    if (game) {
      const resolved = knownResolutions(db, markets);
      roast(at, perpList, markets, resolved, updated, holdings);
    }
    if (delivery) await deliverDueVerdicts(delivery, deliveryPosterFor, logger, gradedAt);
    await updateStandings(gradedAt);
  }

  /** One check at a time: a minute whose check is still reading prices is skipped. */
  function check(): Promise<void> {
    running ??= tick().catch(() => logger.warn("tracking check failed")).finally(() => { running = undefined; });
    return running;
  }

  return {
    /** One check, as the minute timer runs it. */
    tick: check,

    start(): void {
      if (timer || stopped) return;
      timer = setInterval(() => void check(), trackingConfig.tickMs);
      timer.unref();
    },

    async stop(): Promise<void> {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}

export type Tracker = ReturnType<typeof createTracker>;
