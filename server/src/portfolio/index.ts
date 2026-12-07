// Belief → researched Solana portfolio. One build, in three steps:
//   1. code reads the ask (constraints.ts) and builds a grounded shortlist from the curated themes, the assets named and
//      BM25 over the universe, each checked against the live catalog (themes.ts);
//   2. the model (model.ts, OpenAI, when a client is given or OPENAI_API_KEY is set) picks from that shortlist and
//      writes a title, a summary and a line per pick; without one, or when its call fails or its picks hold nothing,
//      the deterministic theme engine picks instead (builder.ts deterministicProposal);
//   3. code verifies every pick and decides the rest (builder.ts buildPortfolio).
import OpenAI from "openai";
import { config } from "../basket/config.ts";
import { formatMoney } from "../basket/money.ts";
import { previewLine } from "../basket/render.ts";
import { isPricedSpot } from "../basket/spot.ts";
import type { Catalog, EventMarket } from "../basket/types.ts";
import type { BeliefClient } from "../reader/reader.ts";
import { buildPortfolio, deterministicProposal, portfolioMinimum, sizePortfolio } from "./builder.ts";
import type { PortfolioOrigin } from "./builder.ts";
import { cleanSummary, parseConstraints, portfolioName, withoutExclusions } from "./constraints.ts";
import { proposePortfolio } from "./model.ts";
import { buildShortlist, candidateEvents, preselectPortfolioEvents } from "./themes.ts";
import type { PortfolioProposal, SpotToken } from "./types.ts";

export {
  basketShareBps, buildPortfolio, deterministicProposal, equalBps, portfolioMinimum, questionOf, sizePortfolio,
} from "./builder.ts";
export type { BuildPortfolioInput, PortfolioOrigin } from "./builder.ts";
export {
  basketNameOf, cleanRationale, cleanSummary, isPortfolioPrompt, onlyNames, parseConstraints, parseExclusions,
  portfolioLimits, portfolioName, requestedCount, requestedCountRaw, themeOf, withoutExclusions,
} from "./constraints.ts";
export { portfolioInstructions, portfolioModelConfig, portfolioOutput, proposePortfolio, renderPortfolioInput } from "./model.ts";
export type { ModelProposal, PortfolioModelDeps, PortfolioModelInput } from "./model.ts";
export {
  assetInfo, availability, buildShortlist, candidateEvents, canonicalSymbol, coverageLine, matchThemes, namedIn,
  preselectPortfolioEvents, resolveExclusions, themeEvent, themes,
} from "./themes.ts";
export type { AssetInfo, Candidate, EventRule, Shortlist, ThemeDef } from "./themes.ts";
export type * from "./types.ts";

/** A thesis longer than this is cut: a sentence or two. */
export const maxThesisChars = 300;
/** Candidates the model reads. */
const modelCandidates = 36;

export interface BuildFromBeliefInput {
  text: string;
  catalog: Catalog;
  /** The model's client; null for the deterministic engine only. Undefined: OpenAI when OPENAI_API_KEY is set. */
  openai?: BeliefClient | null;
  model?: string;
  now?: number;
  /** Hold a crypto asset as a spot token rather than a perp when `spot` lists it as tradable. */
  preferSpot?: boolean;
  /** Spot tokens focal can swap into (Workstream A's catalog). */
  spot?: readonly SpotToken[];
  /** Optional orderbook refresh for candidate prediction markets before quoting event legs. */
  refreshEvents?: (marketIds: readonly string[], candidates: readonly EventMarket[]) => Promise<Map<string, { market: EventMarket; asOf: number }>>;
  origin?: PortfolioOrigin;
  logger?: Pick<Console, "warn">;
}

let defaultClient: OpenAI | undefined;

/** Hard cap on live event orderbook refresh during portfolio builds so Jupiter 429s never stall a reply. */
const refreshEventsTimeoutMs = 3_000;

/** A researched portfolio for a belief. Never throws on a model failure: the deterministic engine builds it instead. */
export async function buildPortfolioFromBelief(input: BuildFromBeliefInput): Promise<PortfolioProposal> {
  const { catalog, logger = console } = input;
  const now = input.now ?? Date.now();
  const thesis = input.text.replace(/\s+/g, " ").trim().slice(0, maxThesisChars);
  const constraints = parseConstraints(thesis, catalog);
  const spot: readonly SpotToken[] = input.spot
    ?? (catalog.spots?.filter(isPricedSpot).map((token) => ({
      symbol: token.symbol, name: token.name, mint: token.mint, tradable: true,
    })) ?? []);
  const shortlist = buildShortlist({
    theme: constraints.theme || withoutExclusions(thesis), named: constraints.named,
    excluded: new Set(constraints.excludedSymbols), catalog, spot, preferSpot: input.preferSpot === true,
    direction: constraints.direction, excludePerps: constraints.excludePerps,
  });
  // Refresh live orderbooks for top candidate prediction markets only when the shortlist has real candidates
  // and bounded to refreshEventsTimeoutMs so rate limits never stall portfolio builds.
  let liveCatalog = catalog;
  if (input.refreshEvents && shortlist.holdable > 0 && !constraints.excludeEvents && !constraints.namedOnly && catalog.events.length) {
    const needsBooks = preselectPortfolioEvents(constraints.theme || thesis, shortlist.themes, catalog.events, now, 3)
      .filter((market) => market.yesAsks.length === 0 && market.noAsks.length === 0);
    if (needsBooks.length) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const quotes = await Promise.race([
          input.refreshEvents(needsBooks.map((m) => m.marketId), needsBooks),
          new Promise<null>((resolve) => {
            timeout = setTimeout(() => resolve(null), refreshEventsTimeoutMs);
          }),
        ]);
        if (quotes && quotes.size) {
          let asOf = catalog.asOf;
          const events = catalog.events.map((market) => {
            const quote = quotes.get(market.marketId);
            if (!quote || now - quote.asOf > config.maxCatalogAgeMs) return market;
            asOf = Math.min(asOf, quote.asOf);
            return quote.market;
          });
          liveCatalog = { ...catalog, asOf, events };
        }
      } catch {
        logger.warn("portfolio event orderbook refresh failed");
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
      }
    }
  }
  const common = { thesis, constraints, catalog: liveCatalog, now, shortlist, spot, preferSpot: input.preferSpot === true, origin: input.origin };

  const client = input.openai === undefined
    ? (process.env.OPENAI_API_KEY ? (defaultClient ??= new OpenAI({ logLevel: "off", maxRetries: 0 })) : null)
    : input.openai;
  const holdable = shortlist.candidates.filter(({ status }) => status === "eligible" || status === "spot").slice(0, modelCandidates);
  if (client && holdable.length) {
    try {
      const events = constraints.excludeEvents ? [] : candidateEvents(constraints.theme || thesis, shortlist.themes, liveCatalog.events, now);
      const proposal = await proposePortfolio({ thesis, constraints, candidates: holdable, events, now }, { client, model: input.model });
      const built = buildPortfolio({
        ...common, picks: proposal.picks, engine: "model",
        name: portfolioName(proposal.name, thesis, shortlist.themes),
        summary: cleanSummary(proposal.summary) || deterministicProposal({ thesis, constraints, shortlist, catalog: liveCatalog, now }).summary,
      });
      if (built.holdings.length) return built;
      // When the model intentionally returned zero picks for a non-curated thesis, trust its "no fit" verdict
      // instead of letting the offline fallback force unrelated assets.
      if (!proposal.picks.length && !constraints.namedOnly && shortlist.themes.length === 0) return built;
      logger.warn("portfolio model picks held nothing; the theme engine builds it");
    } catch (error) {
      logger.warn(`portfolio model failed; the theme engine builds it: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
  const offline = deterministicProposal({ thesis, constraints, shortlist, catalog: liveCatalog, now });
  return buildPortfolio({ ...common, ...offline, engine: "deterministic" });
}

const pct = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`;

/** A holding as the card says it: "25% long NVDA perp", "20% yes on Fed Decision in December? No change". */
function holdingLine({ targetBps, venueKind, side, symbol, name, rationale }: PortfolioProposal["holdings"][number]): string {
  const what = venueKind === "event" ? `${side} on ${name}` : venueKind === "spot" ? `${symbol} spot` : `${side} ${symbol} perp`;
  return `${pct(targetBps)} ${what} · ${rationale}`;
}

/**
 * The portfolio as a chat card (iMessage, Telegram): its name and thesis, each holding with its allocation and line,
 * what was left out and why, and, at `amountMicros`, what the basket pays when the thesis is right, when nothing moves
 * and at most loses, or the least a call takes when the amount is under it. Every number is from code.
 */
export function formatPortfolioCard(
  proposal: PortfolioProposal, amountMicros: bigint, marks: ReadonlyMap<string, bigint> = new Map(),
): string {
  const lines = [proposal.holdings.length ? `${proposal.name} · ${proposal.holdings.length} holdings` : proposal.name, proposal.summary, ""];
  lines.push(...proposal.holdings.map(holdingLine));
  if (proposal.leftOut.length) {
    lines.push("", `left out: ${proposal.leftOut.map(({ ticker, reason }) => `${ticker} (${reason})`).join(" · ")}`);
  }
  if (proposal.unresolvedExclusions?.length) {
    lines.push(`note: couldn't match ${proposal.unresolvedExclusions.map((term) => `“${term}”`).join(", ")} to an asset, so nothing was left out for it.`);
  }
  if (proposal.shortfall) lines.push(proposal.shortfall);
  const minimum = portfolioMinimum(proposal);
  if (proposal.basket && minimum !== null) {
    const sized = sizePortfolio(proposal, amountMicros);
    lines.push("");
    // The preview is the basket's own: at its share of the amount when spot holdings take the rest.
    if (amountMicros >= minimum && sized.basket?.kind === "sized") lines.push(previewLine(proposal.basket, sized.basketMicros, marks));
    lines.push(`min ${formatMoney(minimum)}`);
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
