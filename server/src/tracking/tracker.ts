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
// skipped that tick. Each card gets one message a tick, its tailers together, as a reply to the card
// through the chat loop's pacing.
//
// Never twice: an update is recorded (new reference, when, the resolution said) before it's sent, so
// a restart can't send it again, and a failed or ambiguous send is logged and never retried.
import type { DatabaseSync } from "node:sqlite";
import type { EventLeg, PerpMarket } from "../basket/index.ts";
import { paperLabel, paperTable } from "../bot/executor.ts";
import { handleFallback } from "../bot/transport.ts";
import { atomically, ExecutionStorage } from "../execution/storage.ts";
import type { CatalogProvider } from "../bot/catalog.ts";
import type { JupiterClient } from "../venues/jupiter.ts";
import type { ChatApp } from "../wallets/identities.ts";
import { groupBy, openHoldings, spendOf } from "./holdings.ts";
import type { HeldEvent, Holding } from "./holdings.ts";
import { eventValue, parseMarketState, perpValue } from "./value.ts";
import type { MarketState } from "./value.ts";
import { basketSubject, moveLine, resolutionLine, resolutionPhrase } from "./voice.ts";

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
}

export interface TrackerQuotes {
  /** Phoenix perps with a fresh mark. */
  perps(now: number): readonly PerpMarket[];
  market(marketId: string): Promise<MarketState>;
}

/** The live catalog's Phoenix marks (refreshed every 15 s) and Jupiter's market reads, through its rate limit. */
export function liveQuotes(catalog: Pick<CatalogProvider, "forTime">, jupiter: Pick<JupiterClient, "market">): TrackerQuotes {
  return {
    perps: (now) => catalog.forTime(now).perps,
    market: async (marketId) => parseMarketState(await jupiter.market(marketId), marketId, Date.now()),
  };
}

export interface TrackerDeps {
  db: DatabaseSync;
  members: { name(handle: string, fallback: string): string };
  quotes: TrackerQuotes;
  /** The loop posting in this app's groups, if it's on. */
  posters(app: ChatApp): Poster | undefined;
  logger: Pick<Console, "warn">;
}

/** 11pm to 9am on this Mac's clock. */
export function isQuiet(at: number): boolean {
  const hour = new Date(at).getHours();
  return hour >= trackingConfig.quiet.fromHour || hour < trackingConfig.quiet.untilHour;
}

interface Valued {
  holding: Holding;
  value: bigint;
  /** What its open event legs are worth less what went into them. */
  eventGap: bigint;
  /** The leg whose market resolved this tick and hasn't been said. */
  resolved?: { leg: HeldEvent; won: boolean; value: bigint };
}

export function createTracker({ db, members, quotes, posters, logger }: TrackerDeps) {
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
  function value(holding: Holding, perps: ReadonlyMap<string, PerpMarket>, markets: ReadonlyMap<string, MarketState>,
    already: ReadonlyMap<string, boolean> | undefined): Valued | undefined {
    let total = 0n;
    let eventGap = 0n;
    let resolved: Valued["resolved"];
    for (const leg of holding.legs) {
      let worth: bigint | undefined;
      if (leg.kind === "perp") {
        worth = perpValue(leg, perps.get(leg.symbol));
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

  /** The card's message: its resolution if one is due, else its moves. Undefined when nothing is due. */
  function message(card: readonly Valued[], at: number): { text: string; valued: Valued[] } | undefined {
    const name = (holding: Holding) => members.name(holding.handle, handleFallback(holding.handle));
    const first = card[0]!.holding;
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
      text = moveLine(basketSubject(first.basket), valued.map(({ holding, value }) => ({
        name: name(holding), inMicros: holding.amountMicros, valueMicros: value,
      })));
    }
    return { text: first.mode === "paper" ? `${text}\n${paperLabel}` : text, valued };
  }

  async function tick(): Promise<void> {
    if (stopped || isQuiet(Date.now())) return;
    const holdings = openHoldings(db, execution).filter((holding) => posters(holding.app) && !posters(holding.app)!.stopped);
    if (!holdings.length) return;
    const resolutions = said();
    // Only markets still unresolved in a held basket are read.
    const marketIds = new Set(holdings.flatMap((holding) => holding.legs.flatMap((leg) =>
      leg.kind === "event" && !resolutions.get(holding.confirmationId)?.has(leg.marketId) ? [leg.marketId] : [])));
    const markets = new Map<string, MarketState>();
    for (const marketId of marketIds) {
      markets.set(marketId, await quotes.market(marketId));
      if (stopped) return;
    }
    const at = Date.now();
    if (isQuiet(at)) return;
    const perps = new Map(quotes.perps(at).map((market) => [market.symbol, market]));
    const valued = holdings.flatMap((holding) => value(holding, perps, markets, resolutions.get(holding.confirmationId)) ?? []);
    for (const basket of valued) seed(basket);
    const cards = groupBy(valued, ({ holding }) => `${holding.mode}:${holding.offerId}`);
    for (const card of cards.values()) {
      const { groupId, cardId, offerId, app } = card[0]!.holding;
      const poster = posters(app);
      const due = message(card, at);
      if (!due || !poster || poster.stopped || stopped) continue;
      record(due.valued, at);
      void poster.update(groupId, cardId, due.text).then((sent) => {
        if (!sent) logger.warn("tracking update not sent", { groupId, offerId });
      });
    }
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
