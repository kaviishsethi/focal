// Every social game message, in focal's voice: lowercase, calm, no exclamation marks, no bullets,
// a handful of lines a chat can take. Every number comes from the deterministic rows passed in: a
// gain rounded down to the cent, a loss rounded up, a move as a whole percent.
import { MICRO_PER_CENT } from "../basket/config.ts";
import { abs, divideUp, formatMoney } from "../basket/money.ts";
import { cleanChatText } from "../basket/render.ts";
import { foldedHandles } from "./rivalries.ts";
import { tradePnl } from "./scores.ts";
import type { AllTalkRow, GroupRecap, LeaderboardRow, Rivalry, TradeRecord } from "./types.ts";

/** At most this many rows of a board, so the message stays a message. */
const boardRows = 10;

/** At most this many characters of a quote or a subject. */
export const labelLength = 40;

/** A gain or loss to the cent: a gain rounded down, a loss rounded up. Zero below a cent. */
export function centsRounded(pnl: bigint): bigint {
  return pnl < 0n
    ? -divideUp(abs(pnl), MICRO_PER_CENT) * MICRO_PER_CENT
    : (pnl / MICRO_PER_CENT) * MICRO_PER_CENT;
}

/** "up $0.60", "down $5", "flat". */
export function resultWords(pnl: bigint): string {
  const shown = centsRounded(pnl);
  return shown === 0n ? "flat" : `${shown < 0n ? "down" : "up"} ${formatMoney(abs(shown))}`;
}

/** "+$0.60", "-$5", "$0": a member's profit on its own. */
export function signedMoney(pnl: bigint): string {
  const shown = centsRounded(pnl);
  return `${shown > 0n ? "+" : ""}${formatMoney(shown)}`;
}

/** "up 12%", "down 8%", "flat": a signed move in whole percent. */
export function percentWords(pct: number): string {
  return pct === 0 ? "flat" : `${pct < 0 ? "down" : "up"} ${abs(BigInt(pct))}%`;
}

/** Cut to `labelLength` at the last word boundary, or there when one word runs past it. */
export function clip(text: string, length: number = labelLength): string {
  if (text.length <= length) return text;
  const head = text.slice(0, length + 1);
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : head.slice(0, length)).trim();
}

const name = (member: string) => cleanChatText(member);

/** "leaderboard", then each member's profit and how often they were right. */
export function formatLeaderboard(rows: readonly LeaderboardRow[]): string {
  if (!rows.length) return "no one's on the board yet.";
  const lines = rows.slice(0, boardRows).map((row) => {
    const parts = [`${name(row.name)} ${signedMoney(row.totalPnlMicros)}`];
    if (row.hitRatePct !== null) parts.push(`${row.hitRatePct}% right`);
    if (row.totalVolumeMicros === 0n) parts.push("on paper");
    return parts.join(", ");
  });
  return ["leaderboard", ...lines].join("\n");
}

/** "all talk", then each member's beliefs and how often they were right. */
export function formatAllTalk(rows: readonly AllTalkRow[]): string {
  if (!rows.length) return "nothing on paper only. everyone's put money behind their takes.";
  const lines = rows.slice(0, boardRows).map((row) => {
    const beliefs = `${row.beliefsLogged} ${row.beliefsLogged === 1 ? "belief" : "beliefs"}`;
    const right = row.hitRatePct === null ? "none scored" : `${row.hitRatePct}% right`;
    return `${name(row.name)} ${beliefs}, ${right}`;
  });
  return ["all talk", ...lines].join("\n");
}

/** A fade just landed: "sam's in on nvda, maya faded it for $20. both sides are on the board." */
export function formatRivalryAnnouncement(
  callerName: string, faderName: string, subject: string, faderAmountMicros: bigint,
): string {
  const what = clip(cleanChatText(subject));
  const faded = `${name(faderName)} faded it for ${formatMoney(faderAmountMicros)}. both sides are on the board.`;
  return what ? `${name(callerName)}'s in on ${what}, ${faded}` : `${name(callerName)}'s in, ${faded}`;
}

/**
 * One side's members, once each: "amara, chloe (folded)". While the card is live, a member with no open
 * trade left on it is tagged folded; once it's settled everyone is closed, so nobody is.
 */
function names(participants: Rivalry["callers"], settled: boolean): string {
  const folded = settled ? new Set<string>() : foldedHandles(participants);
  const seen = new Set<string>();
  return participants.flatMap((participant) => {
    if (seen.has(participant.handle)) return [];
    seen.add(participant.handle);
    return [`${name(participant.memberName)}${folded.has(participant.handle) ? " (folded)" : ""}`];
  }).join(", ");
}

/** "rivalries", then each card's two sides and who's ahead. */
export function formatRivalries(rivalries: readonly Rivalry[]): string {
  if (!rivalries.length) return "no rivalries. no one's faded a call yet.";
  const lines = rivalries.slice(0, boardRows).map((rivalry) => {
    const subject = clip(cleanChatText(rivalry.subject) || cleanChatText(rivalry.quote));
    const leader = rivalry.leader === "tied" ? "tied" : `${rivalry.leader} lead`;
    const settled = rivalry.settled ? " settled." : "";
    return `${subject}: ${names(rivalry.callers, rivalry.settled)} vs ${names(rivalry.faders, rivalry.settled)}. `
      + `callers ${signedMoney(rivalry.callerPnlMicros)}, faders ${signedMoney(rivalry.faderPnlMicros)}. ${leader}.${settled}`;
  });
  return ["rivalries", ...lines].join("\n");
}

/**
 * "recap", then the group's live baskets (what's in them and where they stand), what closed ones made
 * ("2 closed, down $3.10"), top, bottom, rivalries and who's most on paper.
 */
export function formatRecap(recap: GroupRecap, closed?: { count: number; pnlMicros: bigint }): string {
  const lines: string[] = [];
  const baskets = `${recap.activeBaskets} ${recap.activeBaskets === 1 ? "basket" : "baskets"} live`;
  if (recap.totalStakedMicros > 0n || recap.activeBaskets > 0) {
    lines.push(`${baskets}, ${formatMoney(recap.totalStakedMicros)} in, ${resultWords(recap.netPnlMicros)}`);
  }
  if (closed && closed.count > 0) lines.push(`${closed.count} closed, ${resultWords(closed.pnlMicros)}`);
  if (recap.topCaller) lines.push(`top: ${name(recap.topCaller.name)} ${signedMoney(recap.topCaller.totalPnlMicros)}`);
  if (recap.biggestLoser && recap.biggestLoser.handle !== recap.topCaller?.handle) {
    lines.push(`bottom: ${name(recap.biggestLoser.name)} ${signedMoney(recap.biggestLoser.totalPnlMicros)}`);
  }
  if (recap.activeRivalries > 0) {
    lines.push(`${recap.activeRivalries} ${recap.activeRivalries === 1 ? "rivalry" : "rivalries"} live`);
  }
  if (recap.allTalkLeader) lines.push(`most on paper: ${name(recap.allTalkLeader.name)}`);
  if (!lines.length) return "nothing to recap yet.";
  return ["recap", ...lines].join("\n");
}

/** A member's baskets: what it's in for, what it's worth, and each one's name. */
export function formatPortfolio(
  memberName: string, open: readonly TradeRecord[], closed: readonly TradeRecord[],
): string {
  const holdings = [...open, ...closed];
  const who = name(memberName);
  if (!holdings.length) return who === "you" ? "nothing open yet." : `${who}. nothing on.`;
  const staked = holdings.reduce((sum, trade) => sum + trade.spentMicros, 0n);
  const pnl = holdings.reduce((sum, trade) => sum + tradePnl(trade), 0n);
  const head = `${who}. ${open.length} open, ${closed.length} closed. ${formatMoney(staked)} in, ${resultWords(pnl)}.`;
  const lines = holdings.slice(0, boardRows).map((trade) =>
    `${clip(cleanChatText(trade.subject))} ${signedMoney(tradePnl(trade))} (${trade.closed ? "closed" : "open"})`);
  return [head, ...lines].join("\n");
}
