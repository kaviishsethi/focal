// What each member holds from a card: the basket's legs with their entry, size and amount in, tied to
// the card (offer), the member and the group. Paper holdings are what PaperExecutor recorded at the
// card's prices; live ones are execution's open positions, with each perp's entry from the run's plan
// and each spot holding's from its planned leg's price.
import type { DatabaseSync } from "node:sqlite";
import type { Basket, Leg } from "../basket/index.ts";
import { paperClosedIds } from "../bot/executor.ts";
import { readBasket } from "../bot/storage.ts";
import type { ExecutionStorage } from "../execution/storage.ts";
import type { LegSpend } from "../social/types.ts";
import type { ChatApp } from "../wallets/identities.ts";

export interface HeldPerp {
  kind: "perp";
  symbol: string;
  side: "long" | "short";
  numBaseLots: bigint;
  /** The mark it entered at, micro-USD per base unit. */
  entry: bigint;
  collateral: bigint;
}

export interface HeldEvent {
  kind: "event";
  marketId: string;
  outcome: "yes" | "no";
  contractsMicro: bigint;
  deposit: bigint;
}

export interface HeldSpot {
  kind: "spot";
  symbol: string;
  /** The allowlisted SPL mint (venues/spot.ts). */
  mint: string;
  decimals: number;
  /** Base units held. */
  tokensAtomic: bigint;
  /** The price it entered at, micro-USD per whole token. */
  entry: bigint;
  usdcMicros: bigint;
}

export type HeldLeg = HeldPerp | HeldEvent | HeldSpot;

export interface Holding {
  confirmationId: number;
  mode: "paper" | "live";
  offerId: string;
  groupId: string;
  /** The chat app the card's group is on. */
  app: ChatApp;
  /** The card's message, which updates reply to. */
  cardId: string;
  /** The member's phone handle. */
  handle: string;
  /** The card's basket as offered: what it's called and what each event leg's market says. */
  basket: Basket;
  legs: HeldLeg[];
  /** What went into the legs. */
  amountMicros: bigint;
}

/** Items by key, each group in the order given. */
export function groupBy<T, K>(items: Iterable<T>, key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) groups.set(key(item), [...groups.get(key(item)) ?? [], item]);
  return groups;
}

export const spendOf = (leg: HeldLeg) => (leg.kind === "perp" ? leg.collateral : leg.kind === "spot" ? leg.usdcMicros : leg.deposit);

export const legSpend = (leg: HeldLeg): LegSpend => (leg.kind === "perp"
  ? { market: leg.symbol, side: leg.side, spentMicros: leg.collateral }
  : leg.kind === "spot" ? { market: leg.symbol, side: "buy", spentMicros: leg.usdcMicros }
    : { market: leg.marketId, side: leg.outcome, spentMicros: leg.deposit });

/** The sized basket's legs as paper holds them: perps at the card's mark, spot at its quoted price, events at its ask. */
export function paperLegs(legs: readonly Leg[]): HeldLeg[] {
  return legs.map((leg): HeldLeg => {
    if (leg.kind === "perp") {
      return { kind: "perp", symbol: leg.symbol, side: leg.side, numBaseLots: leg.numBaseLots, entry: leg.mark, collateral: leg.collateral };
    }
    if (leg.kind === "spot") {
      return {
        kind: "spot", symbol: leg.symbol, mint: leg.mint, decimals: leg.decimals, tokensAtomic: leg.estimatedTokensAtomic,
        entry: leg.entryPriceMicros, usdcMicros: leg.usdcMicros,
      };
    }
    return { kind: "event", marketId: leg.marketId, outcome: leg.outcome, contractsMicro: leg.estimatedContractsMicro, deposit: leg.deposit };
  });
}

export const heldBigints = new Set(["numBaseLots", "entry", "collateral", "contractsMicro", "deposit", "tokensAtomic", "usdcMicros"]);
export const encodeLegs = (legs: readonly HeldLeg[]) =>
  JSON.stringify(legs, (_key, value) => (typeof value === "bigint" ? String(value) : value));
export const decodeLegs = (text: string): HeldLeg[] =>
  JSON.parse(text, (key, value) => (heldBigints.has(key) ? BigInt(value) : value));

type Row = Record<string, unknown>;
const card = (row: Row) => ({
  offerId: String(row.offer_id), groupId: String(row.group_id), cardId: String(row.card_id), app: row.app as ChatApp,
});

/** Every basket members hold now, paper and live, in call order. */
export function openHoldings(db: DatabaseSync, execution: Pick<ExecutionStorage, "openPositions" | "run" | "steps">): Holding[] {
  const holdings: Holding[] = [];
  const add = (holding: Omit<Holding, "basket" | "amountMicros">) => {
    const basket = readBasket(db, holding.offerId);
    if (!basket || holding.legs.length === 0) return;
    holdings.push({ ...holding, basket, amountMicros: holding.legs.reduce((sum, leg) => sum + spendOf(leg), 0n) });
  };

  // Only a posted card in a group focal has read has somewhere to reply. A variant offer (a fade, one
  // leg of a card) carries its card's message, so it replies there too. A folded paper call holds nothing.
  const folded = paperClosedIds(db);
  const paper = db.prepare(`
    SELECT p.confirmation_id, p.handle, p.legs, o.id AS offer_id, o.groupId AS group_id, o.messageId AS card_id, r.app
    FROM paper_executions p JOIN offers o ON o.id = p.ref JOIN reads r ON r.groupId = o.groupId
    WHERE p.kind = 'basket' AND p.legs IS NOT NULL AND o.messageId IS NOT NULL
  `);
  for (const row of paper.all()) {
    if (folded.has(Number(row.confirmation_id))) continue;
    add({ confirmationId: Number(row.confirmation_id), mode: "paper", handle: String(row.handle), ...card(row), legs: decodeLegs(String(row.legs)) });
  }

  const byConfirmation = groupBy(execution.openPositions(), (position) => position.confirmationId);
  const live = db.prepare(`
    SELECT o.id AS offer_id, o.groupId AS group_id, o.messageId AS card_id, r.app
    FROM money_confirmations c JOIN offers o ON o.id = c.ref JOIN reads r ON r.groupId = o.groupId
    WHERE c.id = ? AND c.kind = 'basket' AND o.messageId IS NOT NULL
  `);
  for (const [confirmationId, positions] of byConfirmation) {
    const row = live.get(confirmationId);
    if (!row) continue;
    const plan = execution.run(confirmationId)?.plan as { legs?: Leg[] } | null | undefined;
    const steps = execution.steps(confirmationId);
    const legs: HeldLeg[] = [];
    for (const position of positions) {
      if (position.side === "yes" || position.side === "no") {
        legs.push({ kind: "event", marketId: position.market, outcome: position.side, contractsMicro: position.size, deposit: position.spentMicros });
        continue;
      }
      // A perp's entry is the mark its plan sized it at; a spot holding's, the price its leg was quoted at.
      const legIndex = steps.find((step) => step.signature === position.signature)?.legIndex;
      const planned = legIndex === null || legIndex === undefined ? undefined : plan?.legs?.[legIndex];
      if (position.side === "buy") {
        if (planned?.kind !== "spot" || planned.mint !== position.market) continue;
        legs.push({
          kind: "spot", symbol: planned.symbol, mint: planned.mint, decimals: planned.decimals, tokensAtomic: position.size,
          entry: planned.entryPriceMicros, usdcMicros: position.spentMicros,
        });
        continue;
      }
      if (planned?.kind !== "perp") continue;
      legs.push({
        kind: "perp", symbol: position.market, side: position.side, numBaseLots: position.size, entry: planned.mark,
        collateral: position.spentMicros,
      });
    }
    // A position whose entry can't be read leaves the basket untracked rather than mis-valued.
    if (legs.length !== positions.length) continue;
    add({ confirmationId, mode: "live", handle: positions[0]!.handle, ...card(row), legs });
  }
  return holdings.sort((a, b) => a.confirmationId - b.confirmationId);
}
