// How a card reads in words, shared by the landing studio, the arena, /t/:id and /dashboard.
import type { CardLeg, PublicTakeResponse, SourceKind } from "../public-api.ts";

const VENUE: Record<CardLeg["kind"], string> = { perp: "phoenix · 1x", event: "jupiter prediction", spot: "jupiter · spot" };

/** The venue in a leg's detail line; venues are never logos. */
export const legDetail = (leg: Pick<CardLeg, "kind">) => VENUE[leg.kind];

/**
 * A leg as a ticker, symbol then how it's held: "SOL→SPOT", "NVDA→1X", "TSLA→1X S", "FED→YES". An event's market ID
 * keeps its first part ("NVDA-200" reads NVDA).
 */
export function legTicker(leg: { kind: CardLeg["kind"]; symbol: string; side: CardLeg["side"]; leverage?: number }): string {
  const symbol = (leg.kind === "event" ? leg.symbol.split(/[-_:]/)[0] || leg.symbol : leg.symbol).toUpperCase();
  const lev = leg.leverage ?? 1;
  if (leg.kind === "spot") return `${symbol}→SPOT`;
  if (leg.kind === "perp") return `${symbol}→${lev}X${leg.side === "short" ? " S" : ""}`;
  return `${symbol}→${leg.side.toUpperCase()}`;
}

/** A leg as a holding: "SOL · Spot", "NVDA · 1x Long", "TSLA · 3x Short", "FED · Yes". */
export function legName(leg: { kind: CardLeg["kind"]; symbol: string; side: string; leverage?: number }): string {
  const symbol = (leg.kind === "event" ? leg.symbol.split(/[-_:]/)[0] || leg.symbol : leg.symbol).toUpperCase();
  const lev = leg.leverage ?? 1;
  if (leg.kind === "spot") return `${symbol} · Spot`;
  if (leg.kind === "perp") return `${symbol} · ${lev}x ${leg.side === "short" ? "Short" : "Long"}`;
  return `${symbol} · ${leg.side === "no" ? "No" : "Yes"}`;
}

/** Where a take was said, as a name: "iMessage", "Telegram", "Web", "X". */
export const SOURCE_NAME: Record<SourceKind, string> = { imessage: "iMessage", telegram: "Telegram", web: "Web", x: "X" };

/** "bullish nvda · by dec 31 · medium" */
export function readOf(take: Pick<PublicTakeResponse, "beliefs">): string | undefined {
  const b = take.beliefs[0];
  if (!b) return undefined;
  const what = b.kind === "price" ? `${b.direction === "down" ? "bearish" : "bullish"} ${b.subject}` : `${b.stance ?? "yes"} on ${b.subject}`;
  return `${what} · ${b.horizon} · ${b.confidence}`;
}

/** Words for a point on a take's payoff axis: "if nvda rises 20%". */
export function describeFor(take: Pick<PublicTakeResponse, "beliefs" | "payoff" | "legs">) {
  const belief = take.beliefs[0];
  if (take.payoff?.curve.kind === "binary" || belief?.kind === "event") {
    return (m: number) => (m >= 0 ? "if it comes true" : "if it doesn't");
  }
  const subject = belief?.subject || take.legs[0]?.symbol.toLowerCase() || "it";
  const up = belief?.direction !== "down";
  return (m: number) => {
    if (m === 0) return `if ${subject} doesn't move`;
    const rises = m > 0 === up;
    return `if ${subject} ${rises ? "rises" : "falls"} ${Math.abs(m)}%`;
  };
}

/** Why a take has no basket, in focal's words. */
export const NO_OFFER: Record<string, string> = {
  no_take: "no take in there. just vibes.",
  unknown_subject: "nothing to back this one with yet.",
  no_market: "nothing to back this one with yet.",
  no_price: "nothing to back this one with yet.",
};

/** "just now", "4m", "2h", "3d". */
export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
