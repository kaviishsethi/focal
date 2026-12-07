// Where a confirmed call or fold is carried out. The execution package replaces the paper executor
// with real orders behind this interface. There is no transfer here: an executor only ever opens and
// closes the member's own positions, in their own wallet.
import type { DatabaseSync } from "node:sqlite";
import { config as basketConfig, sizeBasket } from "../basket/index.ts";
import type { Basket, PerpMarket, SpotMarket } from "../basket/index.ts";
import { encodeLegs, heldBigints, paperLegs, spendOf } from "../tracking/holdings.ts";
import type { HeldLeg } from "../tracking/holdings.ts";
import { eventValue, perpValue, spotValue } from "../tracking/value.ts";
import { readBasket } from "./storage.ts";
import { legWhat } from "./voice.ts";

/** What a call that fully went in bought, from the executor's own record of it, never its plan. */
export interface Bought {
  /** Each leg in the card's order, as focal names it ("short btc"), with what it actually put in. */
  legs: readonly { name: string; spentMicros: bigint }[];
  /** The USDC a first trade's gas swap took out of the amount, or 0. */
  gasMicros: bigint;
}

export type ExecutorOutcome = (
  | { kind: "done" }
  | { kind: "insufficient_funds" }
  | { kind: "below_minimum"; minimumMicros: bigint }
  | { kind: "failed" }
  /** May have moved money. Never retried. */
  | { kind: "ambiguous" }
) & {
  /**
   * What focal says about it, one message each, in place of the outcome's usual line (after the 👀
   * for "done"): the gas swap, or which legs of a partial basket went in.
   */
  lines?: readonly string[];
  /** A "done" call whose every leg went in: what it bought, said after the 👀 in place of `lines`. */
  bought?: Bought;
};

export interface BasketCall {
  groupId: string;
  offerId: string;
  handle: string;
  amountMicros: bigint;
  /** The member's recorded confirmation (WalletStorage.recordConfirmation) that covers this amount. */
  confirmationId: number;
  /**
   * True when the process stopped after this call was confirmed and before its outcome was recorded,
   * so this confirmation may already have been acted on. A live executor must reconcile first: look up
   * what it already did under `confirmationId` (its reservation, any signature) and report that, and
   * only act if nothing was started.
   */
  resumed: boolean;
}

/** A member's confirmed fold: everything one of their calls on a card still holds comes off. */
export interface BasketClose {
  groupId: string;
  offerId: string;
  /** The member's recorded close confirmation (live: kind "basket", ref closeRef(openConfirmationId)). */
  confirmationId: number;
  /** The confirmation that opened what's being closed. */
  openConfirmationId: number;
  handle: string;
  /** Marks by Phoenix symbol, micro-USD per base unit; a perp without one is priced from the catalog. */
  markPrices?: ReadonlyMap<string, bigint>;
  /** By Jupiter market ID: the held side's best bid, or the side the market resolved to. */
  eventPrices?: ReadonlyMap<string, { bidMicros: bigint; resolved?: "yes" | "no" }>;
  /** Spot prices by allowlisted mint, micro-USD per whole token; a spot leg without one is priced from the catalog. */
  spotPrices?: ReadonlyMap<string, bigint>;
}

/**
 * done: at least one leg came off (lines say which didn't). nothing_open: the call holds nothing
 * now. failed: nothing came off and nothing moved. ambiguous: nothing recorded, but something may
 * have moved; never retried. The amounts cover only what this close took off.
 */
export interface CloseOutcome {
  kind: "done" | "nothing_open" | "failed" | "ambiguous";
  spentMicros?: bigint;
  proceedsMicros?: bigint;
  realizedPnlMicros?: bigint;
  lines?: readonly string[];
}

export interface Executor {
  /** Shown on every card and every reply about an executed call, the way recorded prices are labelled. */
  readonly label?: string;
  callBasket(call: BasketCall): Promise<ExecutorOutcome>;
  closeBasket?(close: BasketClose): Promise<CloseOutcome>;
}

export const paperLabel = "paper mode. no real money moves.";

/**
 * The paper record of each confirmed call. A basket's row keeps what it would have bought,
 * for tracking: the card's legs sized for the called amount, perps at the card's mark, spot buys at
 * its quoted price and events at its quoted ask.
 */
export function paperTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS paper_executions (
      confirmation_id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind = 'basket'),
      group_id TEXT NOT NULL, ref TEXT NOT NULL, handle TEXT NOT NULL, amount_micros INTEGER NOT NULL,
      at INTEGER NOT NULL, legs TEXT
    ) STRICT;
  `);
  const columns = db.prepare("SELECT name FROM pragma_table_info('paper_executions')").all().map((c) => c.name);
  if (!columns.includes("legs")) db.exec("ALTER TABLE paper_executions ADD COLUMN legs TEXT");
  db.exec(`
    CREATE TABLE IF NOT EXISTS paper_closes (
      open_confirmation_id INTEGER PRIMARY KEY, close_confirmation_id INTEGER NOT NULL, group_id TEXT NOT NULL,
      offer_id TEXT NOT NULL, handle TEXT NOT NULL, spent_micros INTEGER NOT NULL, proceeds_micros INTEGER NOT NULL,
      realized_pnl_micros INTEGER NOT NULL, closed_at INTEGER NOT NULL
    ) STRICT;
  `);
}

/** A paper basket folded: what went in, what its legs came to at the close's prices, and the difference. */
export interface PaperClose {
  openConfirmationId: number;
  closeConfirmationId: number;
  groupId: string;
  offerId: string;
  handle: string;
  spentMicros: bigint;
  proceedsMicros: bigint;
  realizedPnlMicros: bigint;
  closedAt: number;
}

const paperClose = (row: Record<string, unknown>): PaperClose => ({
  openConfirmationId: Number(row.open_confirmation_id),
  closeConfirmationId: Number(row.close_confirmation_id),
  groupId: String(row.group_id),
  offerId: String(row.offer_id),
  handle: String(row.handle),
  spentMicros: BigInt(row.spent_micros as bigint),
  proceedsMicros: BigInt(row.proceeds_micros as bigint),
  realizedPnlMicros: BigInt(row.realized_pnl_micros as bigint),
  closedAt: Number(row.closed_at),
});

/** The paper calls that have been folded, by the confirmation that opened them. */
export function paperClosedIds(db: DatabaseSync): Set<number> {
  return new Set(db.prepare("SELECT open_confirmation_id FROM paper_closes").all().map((row) => Number(row.open_confirmation_id)));
}

/** Paper folds in the order they happened, every member's or one member's. */
export function paperCloses(db: DatabaseSync, handle?: string): PaperClose[] {
  const select = handle === undefined
    ? db.prepare("SELECT * FROM paper_closes ORDER BY closed_at, open_confirmation_id")
    : db.prepare("SELECT * FROM paper_closes WHERE handle = ? ORDER BY closed_at, open_confirmation_id");
  select.setReadBigInts(true);
  return (handle === undefined ? select.all() : select.all(handle)).map(paperClose);
}

const decodePaperLegs = (text: string): HeldLeg[] => JSON.parse(text, (key, value) => (heldBigints.has(key) ? BigInt(value) : value));

/** Records each confirmed call and says it went through. No money moves. */
export class PaperExecutor implements Executor {
  readonly label = paperLabel;
  private readonly db: DatabaseSync;
  private readonly perps: (now: number) => readonly PerpMarket[];
  private readonly spots: (now: number) => readonly SpotMarket[];

  /**
   * `perps`: the catalog's Phoenix markets, for a perp's lot size (and its mark, when a close names none). `spots`: the
   * catalog's spot tokens, for a spot leg's price when a close names none.
   */
  constructor(db: DatabaseSync, options: {
    perps?: (now: number) => readonly PerpMarket[];
    spots?: (now: number) => readonly SpotMarket[];
  } = {}) {
    this.db = db;
    this.perps = options.perps ?? (() => []);
    this.spots = options.spots ?? (() => []);
    paperTable(db);
  }

  // Records are keyed by confirmation, so a resumed call simply finishes, and says what it recorded the first time.
  async callBasket({ groupId, offerId, handle, amountMicros, confirmationId }: BasketCall): Promise<ExecutorOutcome> {
    const basket = readBasket(this.db, offerId);
    const sized = basket && sizeBasket(basket, amountMicros);
    const legs = sized?.kind === "sized" ? encodeLegs(paperLegs(sized.basket.legs)) : null;
    this.record(confirmationId, groupId, offerId, handle, amountMicros, legs);
    const bought = basket && this.bought(confirmationId, offerId, basket);
    return bought ? { kind: "done", bought } : { kind: "done" };
  }

  /** What a paper call bought: its recorded legs, named from the card's own, never sized again. */
  private bought(confirmationId: number, offerId: string, basket: Basket): Bought | undefined {
    const row = this.db.prepare("SELECT legs FROM paper_executions WHERE confirmation_id = ? AND kind = 'basket' AND ref = ?")
      .get(confirmationId, offerId);
    if (!row || row.legs === null) return undefined;
    const held = decodePaperLegs(String(row.legs));
    const legs = held.flatMap((leg, index) => {
      const offered = basket.legs[index];
      const same = offered?.kind === "perp" ? leg.kind === "perp" && leg.symbol === offered.symbol && leg.side === offered.side
        : offered?.kind === "spot" ? leg.kind === "spot" && leg.mint === offered.mint
          : offered?.kind === "event" && leg.kind === "event" && leg.marketId === offered.marketId && leg.outcome === offered.outcome;
      return offered && same ? [{ name: legWhat(offered), spentMicros: spendOf(leg) }] : [];
    });
    return legs.length && legs.length === held.length ? { legs, gasMicros: 0n } : undefined;
  }

  /**
   * Folds a paper call at the close's prices, valued the way tracking values a held leg (a spot holding
   * at its token's price) but with an open event leg sold at its bid. All legs or none: a leg with no price closes nothing. Keyed by the
   * opening confirmation, so a repeated close reports the first one.
   */
  async closeBasket(close: BasketClose): Promise<CloseOutcome> {
    const { db } = this;
    const done = (row: PaperClose): CloseOutcome => ({
      kind: "done", spentMicros: row.spentMicros, proceedsMicros: row.proceedsMicros, realizedPnlMicros: row.realizedPnlMicros,
    });
    const earlier = () => paperCloses(db, close.handle).find((row) => row.openConfirmationId === close.openConfirmationId);
    const opened = db.prepare("SELECT handle, ref, legs FROM paper_executions WHERE confirmation_id = ? AND kind = 'basket'").get(close.openConfirmationId);
    if (!opened || opened.handle !== close.handle || opened.ref !== close.offerId || opened.legs === null) return { kind: "nothing_open" };
    const before = earlier();
    if (before) return before.closeConfirmationId === close.confirmationId ? done(before) : { kind: "nothing_open" };

    const now = Date.now();
    const perps = new Map(this.perps(now).map((market) => [market.symbol, market]));
    const spots = new Map(this.spots(now).map((market) => [market.mint, market]));
    const { contractScale } = basketConfig.event;
    let spentMicros = 0n;
    let proceedsMicros = 0n;
    for (const leg of decodePaperLegs(String(opened.legs))) {
      let worth: bigint | undefined;
      if (leg.kind === "perp") {
        const market = perps.get(leg.symbol);
        const mark = close.markPrices?.get(leg.symbol) ?? market?.mark ?? null;
        worth = market && mark !== null ? perpValue(leg, { mark, baseLotsDecimals: market.baseLotsDecimals }) : undefined;
      } else if (leg.kind === "spot") {
        const given = close.spotPrices?.get(leg.mint);
        worth = spotValue(leg, given === undefined ? spots.get(leg.mint) : { mint: leg.mint, decimals: leg.decimals, priceMicros: given });
      } else {
        const price = close.eventPrices?.get(leg.marketId);
        worth = price?.resolved ? eventValue(leg, { kind: "resolved", result: price.resolved })
          : price && price.bidMicros > 0n ? leg.contractsMicro * price.bidMicros / contractScale : undefined;
      }
      if (worth === undefined) return { kind: "failed" };
      spentMicros += spendOf(leg);
      proceedsMicros += worth;
    }
    db.prepare(`
      INSERT INTO paper_closes (open_confirmation_id, close_confirmation_id, group_id, offer_id, handle, spent_micros, proceeds_micros,
        realized_pnl_micros, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).run(close.openConfirmationId, close.confirmationId, close.groupId, close.offerId, close.handle, spentMicros, proceedsMicros,
      proceedsMicros - spentMicros, now);
    const recorded = earlier();
    return recorded && recorded.closeConfirmationId === close.confirmationId ? done(recorded) : { kind: "nothing_open" };
  }

  private record(confirmationId: number, groupId: string, ref: string, handle: string, amount: bigint, legs: string | null): void {
    this.db.prepare(`
      INSERT INTO paper_executions (confirmation_id, kind, group_id, ref, handle, amount_micros, at, legs)
      VALUES (?, 'basket', ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).run(confirmationId, groupId, ref, handle, amount, Date.now(), legs);
  }
}
