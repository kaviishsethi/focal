// A card's split and payoff at any amount, from the one preview the server priced it at.
// Mirrors server/src/basket/size.ts: a take with one perp and one event gives the event (the kicker) a quarter of the
// amount, or $5 when that's more, and the perp the rest; one leg per belief splits equally. Curves run along the
// take's own axis (server/src/basket/payoff.ts): +20 means the underlying moved 20% the way the take said.
import type { PayoffView, PublicTakeResponse } from "../public-api.ts";

/** The event leg's least deposit (server/src/basket/config.ts). */
export const KICKER_MIN_USD = 5;
const KICKER_SHARE = 0.25;

const cents = (usd: number) => Math.round(usd * 100);
const floorCents = (usd: number) => Math.floor(usd * 100 + 1e-6) / 100;

/** Each leg's dollars at `amount`, in leg order, or null when the legs' split can't be read from the card. */
export function legShares(take: Pick<PublicTakeResponse, "legs" | "beliefs">, amount: number): number[] | null {
  const { legs } = take;
  if (legs.length === 0) return null;
  const paired = take.beliefs.length === 1 && legs.length === 2 && legs.some((l) => l.kind === "perp") && legs.some((l) => l.kind === "event");
  if (paired) {
    const kicker = Math.max(floorCents(amount * KICKER_SHARE), KICKER_MIN_USD);
    return legs.map((leg) => (leg.kind === "event" ? kicker : (cents(amount) - cents(kicker)) / 100));
  }
  if (legs.length === take.beliefs.length) return legs.map(() => floorCents(amount / legs.length));
  return null;
}

/**
 * The card's curve at `amount`. Equal splits scale linearly. A perp-and-event pair changes its split below $20 (the
 * kicker's $5 floor), so its curve is taken apart: the perp is 1x along the take's axis (its P&L is its share times
 * the move), the event is the rest, and each part is rescaled by its own share.
 */
export function curveAt(take: Pick<PublicTakeResponse, "legs" | "beliefs" | "payoff" | "previewUsd">, amount: number): PayoffView["curve"] | null {
  const { payoff, previewUsd } = take;
  if (!payoff || !previewUsd) return null;
  const ratio = amount / previewUsd;
  if (payoff.curve.kind === "binary") {
    return { kind: "binary", rightUsd: payoff.curve.rightUsd * ratio, wrongUsd: payoff.curve.wrongUsd * ratio };
  }
  const before = legShares(take, previewUsd);
  const after = legShares(take, amount);
  const perpAt = take.legs.findIndex((l) => l.kind === "perp");
  const eventAt = take.legs.findIndex((l) => l.kind === "event");
  const pair = before && after && perpAt >= 0 && eventAt >= 0 && take.legs.length === 2;
  return {
    kind: "moves",
    points: payoff.curve.points.map(({ movePct, pnlUsd }) => {
      if (!pair) return { movePct, pnlUsd: pnlUsd * ratio };
      const perp = (before[perpAt]! * movePct) / 100;
      const event = pnlUsd - perp;
      return { movePct, pnlUsd: (perp * after[perpAt]!) / before[perpAt]! + (event * after[eventAt]!) / before[eventAt]! };
    }),
  };
}

/** P&L at `movePct`, read straight off the curve between its points. */
export function pnlAt(points: readonly { movePct: number; pnlUsd: number }[], movePct: number): number {
  if (points.length === 0) return 0;
  if (movePct <= points[0]!.movePct) return points[0]!.pnlUsd;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (movePct <= b.movePct) return b.movePct === a.movePct ? b.pnlUsd : a.pnlUsd + ((b.pnlUsd - a.pnlUsd) * (movePct - a.movePct)) / (b.movePct - a.movePct);
  }
  return points[points.length - 1]!.pnlUsd;
}

/** The first move where the curve crosses from a loss to a gain, or null when it never does. */
export function breakeven(points: readonly { movePct: number; pnlUsd: number }[]): number | null {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (a.pnlUsd < 0 && b.pnlUsd >= 0) return a.movePct + ((b.movePct - a.movePct) * -a.pnlUsd) / (b.pnlUsd - a.pnlUsd);
  }
  return null;
}

/**
 * Where the breakeven label starts, in px from the plot's left edge: `gap` past the line where the whole label fits in
 * the plot, else ending `gap` before it, and never past the plot's left edge.
 */
export function breakevenLabelLeft(line: { left: number; right: number }, labelWidth: number, plotWidth: number, gap = 8): number {
  const after = line.right + gap;
  return after + labelWidth <= plotWidth ? after : Math.max(line.left - gap - labelWidth, 0);
}

/** "$1,240.50", "$20", "$0.30": whole dollars drop their cents. */
export function usd(value: number, keepCents = false): string {
  const abs = Math.abs(value);
  const whole = Math.abs(abs - Math.round(abs)) < 0.005 && !keepCents;
  return `$${abs.toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}

/** A signed figure as Bluff prints it: arrow, sign, true minus. */
export function signedUsd(value: number): { text: string; tone: "gain" | "loss" | "flat" } {
  const rounded = Math.round(value * 100) / 100;
  if (rounded === 0) return { text: "$0.00", tone: "flat" };
  return rounded > 0
    ? { text: `▲ +${usd(rounded, true)}`, tone: "gain" }
    : { text: `▼ −${usd(rounded, true)}`, tone: "loss" };
}
