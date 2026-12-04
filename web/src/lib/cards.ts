// How a card reads in words, shared by the landing studio, the arena, /t/:id and /dashboard.
import type { CardLeg, PublicTakeResponse } from "../public-api.ts";

/** The venue in a leg's detail line; venues are never logos. */
export const legDetail = (leg: Pick<CardLeg, "kind">) => (leg.kind === "perp" ? "phoenix · 1x" : "jupiter prediction");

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

/** Why a take has no basket, in Bluff's words. */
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
