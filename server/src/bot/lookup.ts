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
import { openAiServiceTier, readerConfig } from "../reader/config.ts";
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
const maxResearchChars = 280;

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

const researchInstructions = [
  "You answer a user's quick market, macro, or asset research question in a 1:1 investing chat.",
  "Use web search to find accurate, up-to-date facts.",
  "Return JSON matching the schema: { \"reason\": string | null }.",
  "Rules for `reason`:",
  "- 1 to 2 short, neutral, factual sentences, lowercase, max 250 characters.",
  "- Give the direct factual answer (what is moving markets today, earnings/macro dates, what an asset/company/ETF/protocol is, recent catalysts, or key differences in a comparison).",
  "- NEVER give opinions, price targets, predictions, or financial advice. Never use words like bullish, bearish, buy, sell, undervalued, overvalued, opportunity.",
  "- NEVER invent live asset prices or prediction market odds (deterministic venue numbers are added by code).",
  "- NEVER include URLs, markdown, citations, bullet points, or exclamation marks.",
  "- If you cannot verify a factual answer, return null.",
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
  if (!normalized || normalized === "markets" || normalized === "market") return {};
  const words = tokenize(subject);
  const candidates = [normalized, ...words.filter((word) => word !== normalized)];
  const curated = findAsset(subject) ?? words.map((word) => findAsset(word)).find((symbol) => symbol !== undefined);
  const thousands = (symbol: string) => (/^k[A-Z]/.test(symbol) ? symbol.slice(1).toLowerCase() : undefined);
  const stripTrailingX = (symbol: string) => (symbol.endsWith("x") && symbol.length >= 3 ? symbol.slice(0, -1).toLowerCase() : undefined);

  const instrument = catalog.instruments.find(({ symbol, name }) =>
    candidates.includes(symbol.toLowerCase())
    || (thousands(symbol) !== undefined && candidates.includes(thousands(symbol)!))
    || (curated !== undefined && symbol === curated)
    || (name !== null && candidates.includes(name.toLowerCase())),
  );
  const perpMarket: PerpMarket | undefined = instrument
    ? catalog.perps.find((market) => market.symbol === instrument.symbol && market.mark !== null && market.mark > 0n)
    : catalog.perps.find((market) =>
      (candidates.includes(market.symbol.toLowerCase()) || (thousands(market.symbol) !== undefined && candidates.includes(thousands(market.symbol)!)))
      && market.mark !== null && market.mark > 0n,
    );
  const spotMarket = perpMarket
    ? undefined
    : (catalog.spots ?? []).find((spot) =>
      spot.priceMicros !== null && spot.priceMicros > 0n
      && (candidates.includes(spot.symbol.toLowerCase())
        || (stripTrailingX(spot.symbol) !== undefined && candidates.includes(stripTrailingX(spot.symbol)!))
        || (curated !== undefined && (spot.symbol === curated || stripTrailingX(spot.symbol) === curated.toLowerCase()))
        || candidates.includes(spot.name.toLowerCase())
        || spot.aliases.some((alias) => candidates.includes(alias))),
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
    const cleanEvent = cleanChatText(bestEvent.eventTitle).replace(/[?!.]+$/, "").trim();
    const cleanMarket = cleanChatText(bestEvent.title).replace(/[?!.]+$/, "").trim();
    const title = !cleanMarket || cleanMarket.toLowerCase() === "yes" || cleanMarket.toLowerCase() === cleanEvent.toLowerCase()
      ? cleanEvent
      : cleanMarket.toLowerCase().includes(cleanEvent.toLowerCase())
        ? cleanMarket
        : cleanEvent
          ? `${cleanEvent} — ${cleanMarket}`
          : cleanMarket;
    snapshot.event = { marketId: bestEvent.marketId, title, yesCents };
  }
  return snapshot;
}

/** Cleans model catalyst or basic research text into focal's deadpan lowercase voice. */
export function sanitizeCatalyst(raw: string | null | undefined, maxChars = maxCatalystChars): string | null {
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
  const clipped = cleaned.length > maxChars
    ? `${cleaned.slice(0, maxChars - 1).replace(/\s+\S*$/, "")}…`
    : cleaned;
  return /[.…]$/.test(clipped) ? clipped : `${clipped}.`;
}

const tickerDisplayOverrides: Readonly<Record<string, string>> = {
  XAUT0: "GOLD",
  XAUM: "GOLD",
  VNXAU: "GOLD",
  WTIOIL: "OIL",
  WBTC: "BTC",
  WETH: "ETH",
};

/** Clean user-facing ticker: hides tokenized wrapper suffixes (QQQx -> QQQ, GLDon -> GLD, kBONK -> BONK). */
export function displayTicker(symbol: string): string {
  const upper = symbol.toUpperCase();
  if (tickerDisplayOverrides[upper]) return tickerDisplayOverrides[upper]!;
  if (/^k[A-Z]{2,}$/.test(symbol)) return symbol.slice(1);
  if (/^[A-Z]{2,6}x$/.test(symbol)) return symbol.slice(0, -1);
  if (/^[A-Z]{2,5}on$/.test(symbol)) return symbol.slice(0, -2);
  return symbol;
}

/** Deterministic summary of what is currently tradable across equities, commodities, crypto, and prediction markets. */
export function formatCatalogSummary(catalog: Catalog, now: number): string {
  const perps = catalog.perps.filter((m) => m.mark !== null && m.mark > 0n);
  const spots = (catalog.spots ?? []).filter((s) => s.priceMicros !== null && s.priceMicros > 0n);
  const events = catalog.events.filter((e) => e.status === "open" && e.closesAt > now && e.buyYesPriceUsd !== null);
  const uniqueAssets = new Set([
    ...perps.map((m) => displayTicker(m.symbol).toUpperCase()),
    ...spots.map((s) => displayTicker(s.symbol).toUpperCase()),
  ]);
  const equities = [...new Set(spots.filter((s) => s.assetClass === "equity").map((s) => displayTicker(s.symbol).toLowerCase()))].slice(0, 5);
  const commodities = [...new Set(spots.filter((s) => s.assetClass === "commodity").map((s) => displayTicker(s.symbol).toLowerCase()))].slice(0, 2);
  const sample = [...equities, ...commodities];
  const samplePart = sample.length ? ` (incl. ${sample.join(", ")})` : "";
  return `${uniqueAssets.size} stocks, etfs, commodities & crypto${samplePart}, and ${events.length.toLocaleString("en-US")} prediction markets. tell me your view on any of them to price it.`;
}

/**
 * Formats a neutral, calm one-message lookup reply: the facts, with no hook after them.
 * Every price/probability comes from `snapshot`; `catalyst` is already sanitized (or null).
 */
export function formatLookupReply(query: LookupQuery, snapshot: VenueSnapshot, catalyst: string | null): string[] {
  const facts: string[] = [];
  if (snapshot.perp) {
    const label = displayTicker(snapshot.perp.symbol).toLowerCase();
    facts.push(`${label}'s at ${formatMoney(snapshot.perp.mark)}${catalyst ? "" : " on phoenix"}.`);
  } else if (snapshot.spot) {
    const label = displayTicker(snapshot.spot.symbol).toLowerCase();
    facts.push(`${label}'s at ${formatMoney(snapshot.spot.priceMicros)}${catalyst ? "" : " on jupiter"}.`);
  }
  if (snapshot.event && ((!snapshot.perp && !snapshot.spot) || query.kind === "quote")) {
    const title = cleanChatText(snapshot.event.title).replace(/[?!.]+$/, "").trim().toLowerCase();
    facts.push(`yes ${snapshot.event.yesCents}¢ on ${title}.`);
  }
  if (catalyst) {
    facts.push(catalyst);
  }
  if (!facts.length) {
    if (query.kind === "research" && query.subject === "markets") {
      return ["nothing clear on that right now."];
    }
    const subject = cleanChatText(query.subject).toLowerCase();
    return [`nothing clear on the tape for ${subject}.`];
  }
  return [facts.join(" ")];
}

export interface CatalystSearcherDeps {
  client: Pick<OpenAI, "responses">;
  model?: string;
}

/** Uses the OpenAI Responses API web_search tool to fetch a concise neutral factual catalyst or basic research answer. */
export function createCatalystSearcher({ client, model = readerConfig.model }: CatalystSearcherDeps): CatalystLookup {
  return async (query, now) => {
    const date = newYorkDate(now);
    const isResearch = query.kind === "research";
    const input = isResearch
      ? `Today is ${date} (America/New_York). User question: "${query.question}" (subject: ${query.subject}).`
      : `Today is ${date} (America/New_York). Group chat question: "${query.question}" (subject: ${query.subject}).`;
    const serviceTier = openAiServiceTier();
    const response = await client.responses.create({
      model,
      instructions: isResearch ? researchInstructions : catalystInstructions,
      input,
      tools: [{ type: "web_search" }],
      reasoning: { effort: "low" },
      text: { format: zodTextFormat(catalystSchema, "catalyst") },
      max_output_tokens: 1_500,
      ...(serviceTier ? { service_tier: serviceTier } : {}),
      store: false,
    }, { timeout: catalystTimeoutMs });
    if (response.status !== "completed") return null;
    try {
      const parsed = catalystSchema.safeParse(JSON.parse(response.output_text));
      return parsed.success ? sanitizeCatalyst(parsed.data.reason, isResearch ? maxResearchChars : maxCatalystChars) : null;
    } catch {
      return null;
    }
  };
}
