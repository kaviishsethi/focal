// Neutral, deadpan factual lookups when Bluff is tagged ("@bluff why is nvda dumping?", "@bluff nvda price").
// Every price and probability comes deterministically from the live venue catalog; optional web search supplies only
// a single neutral factual sentence, never advice or a directional take, and nothing after the facts.
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { MICRO_PER_CENT } from "../basket/config.ts";
import { findAsset } from "../basket/instruments.ts";
import { formatMoney } from "../basket/index.ts";
import { cleanChatText } from "../basket/render.ts";
import type { Catalog, EventMarket, PerpMarket } from "../basket/types.ts";
import { readerConfig } from "../reader/config.ts";
import { newYorkDate } from "../reader/prompt.ts";
import type { LookupQuery } from "./commands.ts";

export type CatalystLookup = (query: LookupQuery, now: number) => Promise<string | null>;

export interface VenueSnapshot {
  perp?: { symbol: string; mark: bigint };
  spot?: { symbol: string; priceMicros: bigint };
  event?: { marketId: string; title: string; yesCents: number };
}

const catalystTimeoutMs = 15_000;
const maxCatalystChars = 150;

const catalystSchema = z.object({
  reason: z.string().nullable(),
});

const catalystInstructions = [
  "You answer a friend's group-chat question asking why an asset or event moved, or what the latest news is.",
  "Use web search to find the concrete, reported factual catalyst from recent news.",
  "Return JSON matching the schema: { \"reason\": string | null }.",
  "Rules for `reason`:",
  "- One short, neutral, factual sentence, lowercase, max 130 characters.",
  "- State ONLY the reported news/catalyst (earnings, guidance, macro print, regulatory headline, exploit, ETF flows, Fed comment, etc.).",
  "- NEVER give opinions, price targets, predictions, or advice. Never use words like bullish, bearish, buy, sell, undervalued, overvalued, opportunity.",
  "- NEVER include prices or percentages (live prices come from code, not you).",
  "- NEVER include URLs, markdown, citations, bullet points, or exclamation marks.",
  "- If there is no clear recent reported catalyst, return null.",
].join("\n");

function normalizeWord(text: string): string {
  return text.replace(/^[\p{P}\s$]+|[\p{P}\s$]+$/gu, "").toLowerCase();
}

function tokenize(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").split(/\s+/).filter((word) => word.length >= 2);
}

/** Resolves a live Phoenix perp and/or top active Jupiter event market for a lookup subject, deterministically. */
export function snapshotForSubject(subject: string, catalog: Catalog, now: number): VenueSnapshot {
  const normalized = normalizeWord(subject);
  const curated = findAsset(subject);
  const thousands = (symbol: string) => (/^k[A-Z]/.test(symbol) ? symbol.slice(1).toLowerCase() : undefined);

  const instrument = catalog.instruments.find(({ symbol, name }) =>
    symbol.toLowerCase() === normalized
    || thousands(symbol) === normalized
    || (curated !== undefined && symbol === curated)
    || (name !== null && name.toLowerCase() === normalized),
  );
  const perpMarket: PerpMarket | undefined = instrument
    ? catalog.perps.find((market) => market.symbol === instrument.symbol && market.mark !== null && market.mark > 0n)
    : catalog.perps.find((market) =>
      (market.symbol.toLowerCase() === normalized || thousands(market.symbol) === normalized)
      && market.mark !== null && market.mark > 0n,
    );
  const spotMarket = perpMarket
    ? undefined
    : (catalog.spots ?? []).find((spot) =>
      spot.priceMicros !== null && spot.priceMicros > 0n
      && (spot.symbol.toLowerCase() === normalized || spot.name.toLowerCase() === normalized || spot.aliases.includes(normalized)),
    );

  // Match active Jupiter event markets by subject tokens (or resolved symbol/name).
  const terms = new Set([
    ...tokenize(subject),
    ...(instrument ? [instrument.symbol.toLowerCase(), ...(instrument.name ? tokenize(instrument.name) : [])] : []),
    ...(spotMarket ? [spotMarket.symbol.toLowerCase(), ...tokenize(spotMarket.name)] : []),
  ]);
  let bestEvent: EventMarket | undefined;
  let bestScore = 0;
  if (terms.size > 0) {
    for (const market of catalog.events) {
      if (market.status !== "open" || market.closesAt <= now || market.buyYesPriceUsd === null) continue;
      const haystack = new Set(tokenize(`${market.eventTitle} ${market.title}`));
      let hits = 0;
      for (const term of terms) {
        if (haystack.has(term)) hits += 1;
      }
      if (hits === 0) continue;
      const score = hits * 1_000_000_000 + Math.min(market.volume, 999_999_999);
      if (score > bestScore) {
        bestScore = score;
        bestEvent = market;
      }
    }
  }

  const snapshot: VenueSnapshot = {};
  if (perpMarket && perpMarket.mark !== null) {
    snapshot.perp = { symbol: perpMarket.symbol, mark: perpMarket.mark };
  } else if (spotMarket && spotMarket.priceMicros !== null) {
    snapshot.spot = { symbol: spotMarket.symbol, priceMicros: spotMarket.priceMicros };
  }
  if (bestEvent && bestEvent.buyYesPriceUsd !== null) {
    const yesCents = Number((bestEvent.buyYesPriceUsd + MICRO_PER_CENT / 2n) / MICRO_PER_CENT);
    const title = bestEvent.title && bestEvent.title.toLowerCase() !== "yes"
      ? bestEvent.title
      : bestEvent.eventTitle;
    snapshot.event = { marketId: bestEvent.marketId, title, yesCents };
  }
  return snapshot;
}

/** Cleans model catalyst text into Bluff's deadpan lowercase single-line voice. */
export function sanitizeCatalyst(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const stripped = raw
    .replace(/\(\s*\[[^\]]+\]\([^)]+\)\s*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/!+/g, ".");
  const cleaned = cleanChatText(stripped)
    .replace(/\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+\./g, ".")
    .trim()
    .toLowerCase();
  if (!cleaned) return null;
  // Guardrail: reject opinion/advice phrasing if the model ever slips.
  if (/\b(?:bullish|bearish|buy the dip|strong buy|strong sell|price target|financial advice|should buy|should sell)\b/i.test(cleaned)) {
    return null;
  }
  const clipped = cleaned.length > maxCatalystChars
    ? `${cleaned.slice(0, maxCatalystChars - 1).replace(/\s+\S*$/, "")}…`
    : cleaned;
  return /[.…]$/.test(clipped) ? clipped : `${clipped}.`;
}

/**
 * Formats a neutral, calm one-message lookup reply: the facts, with no hook after them.
 * Every price/probability comes from `snapshot`; `catalyst` is already sanitized (or null).
 */
export function formatLookupReply(query: LookupQuery, snapshot: VenueSnapshot, catalyst: string | null): string[] {
  const facts: string[] = [];
  if (snapshot.perp) {
    const label = snapshot.perp.symbol.toLowerCase();
    facts.push(`${label}'s at ${formatMoney(snapshot.perp.mark)}${catalyst ? "" : " on phoenix"}.`);
  } else if (snapshot.spot) {
    const label = snapshot.spot.symbol.toLowerCase();
    facts.push(`${label}'s at ${formatMoney(snapshot.spot.priceMicros)}${catalyst ? "" : " on jupiter"}.`);
  }
  if (snapshot.event && ((!snapshot.perp && !snapshot.spot) || query.kind === "quote")) {
    const title = cleanChatText(snapshot.event.title).toLowerCase();
    facts.push(`yes ${snapshot.event.yesCents}¢ on ${title}.`);
  }
  if (catalyst) {
    facts.push(catalyst);
  }
  if (!facts.length) {
    const subject = cleanChatText(query.subject).toLowerCase();
    return [`nothing clear on the tape for ${subject}.`];
  }
  return [facts.join(" ")];
}

export interface CatalystSearcherDeps {
  client: Pick<OpenAI, "responses">;
  model?: string;
}

/** Uses the OpenAI Responses API web_search tool to fetch a single neutral factual catalyst sentence. */
export function createCatalystSearcher({ client, model = readerConfig.model }: CatalystSearcherDeps): CatalystLookup {
  return async (query, now) => {
    const date = newYorkDate(now);
    const input = `Today is ${date} (America/New_York). Group chat question: "${query.question}" (subject: ${query.subject}).`;
    const response = await client.responses.create({
      model,
      instructions: catalystInstructions,
      input,
      tools: [{ type: "web_search" }],
      reasoning: { effort: "low" },
      text: { format: zodTextFormat(catalystSchema, "catalyst") },
      max_output_tokens: 1_500,
      store: false,
    }, { timeout: catalystTimeoutMs });
    if (response.status !== "completed") return null;
    try {
      const parsed = catalystSchema.safeParse(JSON.parse(response.output_text));
      return parsed.success ? sanitizeCatalyst(parsed.data.reason) : null;
    } catch {
      return null;
    }
  };
}
