// A member's record in words, shared by the board, the member profile, the receipt and the demo's live board.
// Everything here reads what the server sent; nothing is inferred from a name.
import type { BoardStanding, Grading, PublicBoardResponse } from "../public-api.ts";

/** "7–3": wins, an en dash, losses. */
export const recordLabel = (row: Pick<BoardStanding, "wins" | "losses">) => `${row.wins}–${row.losses}`;

/** "70%", or "—" before anything's graded. */
export const accuracyLabel = (pct: number | null) => (pct === null ? "—" : `${Math.round(pct)}%`);

/** A streak with its sign and arrow, so colour is never the only signal: "▲ +3", "▼ −2", "0". */
export function streakView(streak: number): { text: string; tone: "gain" | "loss" | "flat"; spoken: string } {
  if (streak > 0) return { text: `▲ +${streak}`, tone: "gain", spoken: `${streak} right in a row` };
  if (streak < 0) return { text: `▼ −${-streak}`, tone: "loss", spoken: `${-streak} wrong in a row` };
  return { text: "0", tone: "flat", spoken: "no streak" };
}

/** An avatar's letters: the name's first letter, and its number when the board numbers a same-named member ("S2"). */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0] ? Array.from(words[0])[0]!.toUpperCase() : "?";
  const last = words.length > 1 ? words[words.length - 1]! : "";
  return /^\d+$/.test(last) ? `${first}${last}` : first;
}

/** A board link carries its share key; a profile link carries the same one. */
export function boardHref(groupId: string, key: string | null): string {
  return `/g/${encodeURIComponent(groupId)}${key ? `?k=${encodeURIComponent(key)}` : ""}`;
}

export function profileHref(groupId: string, memberId: string, key: string | null): string {
  return `/g/${encodeURIComponent(groupId)}/member/${encodeURIComponent(memberId)}${key ? `?k=${encodeURIComponent(key)}` : ""}`;
}

/** A member's receipts on a board, by their opaque ID only: two members can share a name. */
export function receiptsOf(board: PublicBoardResponse, memberId: string): PublicBoardResponse["receipts"] {
  return board.receipts.filter((receipt) => receipt.memberId === memberId);
}

export interface VerdictView {
  word: "right" | "wrong" | "pending";
  tone: "gain" | "loss" | "flat";
  /** "said yes on “fed cuts in december”" */
  call: string;
  /** "resolved no" or "grades after dec 31, 11:59 pm" */
  outcome: string;
}

export function verdictView(grading: Grading): VerdictView {
  const call = `said ${grading.side} on “${grading.title}”`;
  if (grading.status === "pending") {
    return { word: "pending", tone: "flat", call, outcome: `grades after ${when(grading.cutoffAt)}` };
  }
  return {
    word: grading.status,
    tone: grading.status === "right" ? "gain" : "loss",
    call,
    outcome: grading.result ? `resolved ${grading.result}` : "graded",
  };
}

/** A lowercase, local date: "dec 2, 4:05 pm". */
export function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).toLowerCase();
}

/** A lowercase, local date with its year: "dec 2, 2026, 4:05 pm". */
export function whenFull(ms: number): string {
  return new Date(ms)
    .toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
    .toLowerCase();
}

/** A signed money label with its arrow: "+$4.20" → "▲ +$4.20", "-$1.10" → "▼ −$1.10". */
export function signedView(label: string): { text: string; tone: "gain" | "loss" | "flat" } {
  const value = label.trim();
  if (value.startsWith("+")) return { text: `▲ ${value}`, tone: "gain" };
  if (value.startsWith("-") || value.startsWith("−")) return { text: `▼ −${value.slice(1)}`, tone: "loss" };
  return { text: value, tone: "flat" };
}

/** Only an https link is followed out of a page. */
export function safeHttps(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}
