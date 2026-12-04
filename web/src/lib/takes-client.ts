// The Take Studio and Live Arena on the landing page: public-api.ts's take calls, with one difference. When the server
// isn't there (a static build, a unit test, a dev server without the API), the page still works: a take is priced by a
// small local sample generator and every figure it shows is labelled as a sample. The types are public-api.ts's.
import {
  actOnPublicTake,
  fetchPublicTakes,
  PublicApiError,
  submitPublicTake,
  type CardLeg,
  type PayoffView,
  type PublicTakeBelief,
  type PublicTakeResponse,
  type SourceKind,
} from "../public-api.ts";
import { KICKER_MIN_USD, legShares } from "./payoff.ts";

export type { SourceKind };
export type Take = PublicTakeResponse;
export type TakeBelief = PublicTakeBelief;
export type TakeLeg = CardLeg;
export type TakePayoff = PayoffView;
export type TakeCurve = PayoffView["curve"];

/** `live` is false when the figures came from the local sample generator, not the server. */
export interface Loaded<T> {
  data: T;
  live: boolean;
}

export type ActResult = { ok: true; message: string } | { ok: false; reason: string };

/**
 * "The API isn't here": the network failed, a static host answered /api/* with the app's own HTML, or a 404 or 5xx
 * came back without the server's JSON line. Anything else is the server talking.
 */
function unreachable(error: unknown): boolean {
  if (!(error instanceof PublicApiError)) return true;
  return error.reason === null && (error.status === 404 || error.status >= 500);
}

const said = (error: unknown) => (error instanceof PublicApiError && error.reason) || "that didn't take. try again.";

/** Reads and prices a take. Throws only for the server's own refusals (too short, too many right now). */
export async function submitTake(text: string, now = Date.now()): Promise<Loaded<Take>> {
  try {
    return { data: await submitPublicTake({ text, source: "web" }), live: true };
  } catch (error) {
    if (unreachable(error)) return { data: sampleTake({ text, author: "you", source: "web", now }), live: false };
    throw new Error(said(error));
  }
}

/** The arena: live takes when the server answers, else the curated samples. */
export async function listTakes(now = Date.now()): Promise<Loaded<Take[]> & { updatedAt: number }> {
  try {
    const { takes } = await fetchPublicTakes();
    if (takes.length > 0) return { data: takes, live: true, updatedAt: Date.now() };
  } catch (error) {
    if (!unreachable(error)) throw new Error(said(error));
  }
  return { data: sampleArena(now), live: false, updatedAt: now };
}

/** Calls or fades a take in the visitor's own demo session. Samples can't be acted on: they aren't on the server. */
export async function actOnTake(id: string, side: "call" | "fade", amountUsd: number): Promise<ActResult> {
  try {
    const acted = await actOnPublicTake(id, { side, amountUsd });
    return { ok: true, message: acted.message };
  } catch (error) {
    if (unreachable(error)) return { ok: false, reason: "the demo server isn't reachable from here. try it in the live demo." };
    return { ok: false, reason: said(error) };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Samples. One generator prices any text the same way the server's engine shapes a card: one 1x perp on the subject
// plus a kicker event on a strike the take's way, or a single event for a rates take. Prices are fixed and sample.

interface Underlying {
  symbol: string;
  name: string;
  words: RegExp;
  markUsd: number;
}

const UNDERLYINGS: readonly Underlying[] = [
  { symbol: "NVDA", name: "nvda", words: /\b(nvda|nvidia|jensen)\b/, markUsd: 182.4 },
  { symbol: "BTC", name: "btc", words: /\b(btc|bitcoin|sats?)\b/, markUsd: 96_400 },
  { symbol: "ETH", name: "eth", words: /\b(eth|ethereum)\b/, markUsd: 3_610 },
  { symbol: "SOL", name: "sol", words: /\b(sol|solana)\b/, markUsd: 212.3 },
  { symbol: "TSLA", name: "tsla", words: /\b(tsla|tesla|elon)\b/, markUsd: 338.5 },
];

const BEARISH = /\b(cooked|dump(ing|s)?|crash(es|ing)?|short(ing)?|down|drops?|falls?|miss(es)?|tanks?|rugs?|bear(ish)?|no way)\b/;
const RATES = /\b(fed|rates?|fomc|powell)\b/;
const NO_CUT = /\b(no|not|won'?t|hold|pause|no way)\b/;
const MOVES = [-40, -30, -20, -10, 0, 10, 20, 30, 40, 50, 60];

const round2 = (n: number) => Math.round(n * 100) / 100;

function niceStrike(value: number): number {
  const step = value >= 10_000 ? 1_000 : value >= 1_000 ? 50 : value >= 100 ? 5 : 1;
  return Math.round(value / step) * step;
}

/** A target typed into the take ("110k", "$300") when it's on the take's side of the mark and not absurd. */
function typedTarget(text: string, mark: number, up: boolean): number | null {
  for (const m of text.matchAll(/\$?(\d+(?:\.\d+)?)\s*(k)?\b/g)) {
    const value = Number(m[1]) * (m[2] ? 1_000 : 1);
    const move = value / mark - 1;
    if ((up ? move > 0.02 : move < -0.02) && Math.abs(move) < 0.6) return value;
  }
  return null;
}

const money = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: n < 1_000 ? 2 : 0 })}`;

export function sampleTake(input: { text: string; author: string; source: SourceKind; now: number; id?: string; callers?: number; faders?: number }): Take {
  const text = input.text.toLowerCase();
  const base = {
    id: input.id ?? `sample-${Math.abs(hash(input.text)).toString(36)}`,
    source: input.source,
    quote: input.text,
    authorName: input.author,
    url: null,
    receiptId: null,
    cardPngUrl: "",
    callersCount: input.callers ?? 0,
    fadersCount: input.faders ?? 0,
    createdAt: input.now,
  };
  const underlying = UNDERLYINGS.find((u) => u.words.test(text));

  if (!underlying && RATES.test(text)) {
    const stance = NO_CUT.test(text) ? "no" : "yes";
    const priceCents = stance === "yes" ? 62 : 38;
    const take: Take = {
      ...base,
      beliefs: [{ kind: "event", subject: "fed cuts rates in december", direction: null, stance, horizon: "this month", confidence: "medium", tell: null }],
      legs: [{ kind: "event", label: `${stance} on fed cuts rates in december`, symbol: "FED-DEC-CUT", side: stance, reason: `pays $1 a contract ${stance === "yes" ? "if" : "unless"} the fed cuts in december.` }],
      minCallUsd: KICKER_MIN_USD,
      previewUsd: 20,
      payoff: null,
    };
    const right = round2(20 * (100 / priceCents - 1));
    take.payoff = { totalCostUsd: 20, maxLossUsd: 20, scenarios: [], curve: { kind: "binary", rightUsd: right, wrongUsd: -20 } };
    return take;
  }

  if (!underlying) {
    return { ...base, beliefs: [], legs: [], minCallUsd: null, previewUsd: null, payoff: null, noOfferReason: "no_market" };
  }

  const up = !BEARISH.test(text);
  const target = typedTarget(text, underlying.markUsd, up) ?? underlying.markUsd * (up ? 1.12 : 0.88);
  const strike = niceStrike(target);
  const strikePct = Math.abs(strike / underlying.markUsd - 1) * 100;
  // Further strikes cost less: a rough sample price, never a quote.
  const priceCents = Math.min(70, Math.max(8, Math.round(52 - strikePct * 2.2)));
  const take: Take = {
    ...base,
    beliefs: [{ kind: "price", subject: underlying.name, direction: up ? "up" : "down", stance: null, horizon: "by dec 31", confidence: "medium", tell: null }],
    legs: [
      { kind: "perp", label: `${up ? "long" : "short"} ${underlying.name}`, symbol: underlying.symbol, side: up ? "long" : "short", reason: `gains as ${underlying.name} ${up ? "rises" : "falls"}. 1x, so the most it loses is what's in.` },
      { kind: "event", label: `yes on ${underlying.name} ${up ? "above" : "below"} ${money(strike)} on dec 31`, symbol: `${underlying.symbol}-${strike}`, side: "yes", reason: `pays $1 a contract if ${underlying.name} closes ${up ? "above" : "below"} ${money(strike)}.` },
    ],
    minCallUsd: 7,
    previewUsd: 20,
    payoff: null,
  };
  const [perp, event] = legShares(take, 20)!;
  const win = event! * (100 / priceCents - 1);
  const points = [...MOVES, strikePct - 0.01, strikePct].sort((a, b) => a - b).map((movePct) => ({
    movePct,
    pnlUsd: round2((perp! * movePct) / 100 + (movePct >= strikePct ? win : -event!)),
  }));
  take.payoff = { totalCostUsd: 20, maxLossUsd: 20, scenarios: [], curve: { kind: "moves", points } };
  return take;
}

/** The arena's opening takes, the same ones the server seeds (server/src/http/takes.ts), priced as samples. */
export function sampleArena(now: number): Take[] {
  const minute = 60_000;
  return [
    { author: "@jensenmaxi", source: "x", text: "lol jensen's cooking again, i'm not selling nvda", ago: 4, callers: 14, faders: 9 },
    { author: "@satsstacker", source: "x", text: "btc hits 100k this month, easy", ago: 11, callers: 21, faders: 12 },
    { author: "rate watcher", source: "web", text: "fed cuts rates in december, lock it", ago: 26, callers: 17, faders: 5 },
    { author: "bear market barry", source: "web", text: "btc dumping this week, i'm short", ago: 38, callers: 6, faders: 11 },
    { author: "@solmaxi", source: "x", text: "sol mooning to 300", ago: 52, callers: 9, faders: 15 },
    { author: "tesla bear", source: "telegram", text: "tsla misses delivery numbers", ago: 75, callers: 7, faders: 4 },
  ].map((t, i) => sampleTake({ text: t.text, author: t.author, source: t.source as SourceKind, now: now - t.ago * minute, id: `sample-arena-${i}`, callers: t.callers, faders: t.faders }));
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}
