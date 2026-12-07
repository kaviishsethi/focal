import { assets } from "./config.ts";
import type { Instrument, PriceBelief, SpotMarket } from "./types.ts";

function normalize(text: string): string {
  return text.replace(/^[\p{P}\s$]+|[\p{P}\s$]+$/gu, "").toLowerCase();
}

/**
 * FX quote-currency names that move INVERSELY to the listed pair (e.g., "yen" vs USDJPY, where long USDJPY profits
 * when the yen FALLS). Fail closed rather than putting real money on the opposite direction.
 */
const invertedFxSubjects: Readonly<Record<string, ReadonlySet<string>>> = {
  USDJPY: new Set(["yen", "jpy", "japanese yen"]),
};

export function findAsset(subject: string): string | undefined {
  const normalized = normalize(subject);
  return Object.keys(assets).find((symbol) => {
    const entry = assets[symbol]!;
    return entry.aliases.some((alias) => alias === normalized)
      || entry.symbolAliases?.some((alias) => alias.toLowerCase() === normalized) === true;
  });
}

function wholeWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu").test(text);
}

/**
 * Ticker, name and curated alias each resolve separately, on whole strings. Any path with more than one hit means no
 * instrument, with no fall back to the others. The paths that resolve must agree, and when only the ticker resolves,
 * the subject must still name that instrument. Any disagreement or asset-class mismatch resolves to nothing.
 */
export function resolveInstrument(belief: PriceBelief, instruments: readonly Instrument[]): Instrument | undefined {
  if (belief.assetClass === "other") return undefined;
  // Phoenix lists thousand-unit tokens as kBONK, kSHIB and kPEPE.
  const thousands = (symbol: string) => /^k[A-Z]/.test(symbol) ? symbol.slice(1).toLowerCase() : undefined;
  const ticker = belief.ticker === null ? "" : normalize(belief.ticker);
  const subject = normalize(belief.subject);
  const curated = findAsset(belief.subject);
  const curatedTicker = ticker === "" ? undefined : findAsset(ticker);
  const byTicker = ticker === "" ? [] : instruments.filter(({ symbol }) =>
    ticker === symbol.toLowerCase() || ticker === thousands(symbol) || symbol === curatedTicker);
  const byName = subject === "" ? [] : instruments.filter(({ name }) => subject === name?.toLowerCase());
  const byAlias = subject === "" ? [] : instruments.filter(({ symbol }) =>
    subject === thousands(symbol) || symbol === curated);
  if ([byTicker, byName, byAlias].some((hits) => hits.length > 1)) return undefined;
  const [fromTicker] = byTicker;
  const fromSubject = [...new Set([...byName, ...byAlias])];
  if (fromSubject.length > 1) return undefined;

  let instrument = fromSubject[0];
  if (fromTicker) {
    if (instrument && instrument !== fromTicker) return undefined;
    const { symbol, name } = fromTicker;
    const aliases = assets[symbol]?.aliases ?? [];
    if (!instrument && ![symbol, thousands(symbol), name, ...aliases].some((word) => word && wholeWord(belief.subject, word))) {
      return undefined;
    }
    instrument = fromTicker;
  }
  if (!instrument || instrument.assetClass !== belief.assetClass) return undefined;
  if (instrument.assetClass === "fx" && invertedFxSubjects[instrument.symbol]?.has(subject)) return undefined;
  return instrument;
}

/**
 * The curated spot token a crypto price belief names, the same way an instrument resolves: its ticker and its subject
 * each match a token's symbol, name or alias on the whole string, each to at most one token, and both agree; a ticker
 * alone must still be named in the subject. Anything else resolves to nothing.
 */
export function resolveSpot(belief: PriceBelief, spots: readonly SpotMarket[]): SpotMarket | undefined {
  if (belief.assetClass === "other") return undefined;
  const classMatching = spots.filter((spot) => (spot.assetClass ?? "crypto") === belief.assetClass);
  const names = (spot: SpotMarket) => [spot.symbol.toLowerCase(), spot.name.toLowerCase(), ...spot.aliases];
  const ticker = belief.ticker === null ? "" : normalize(belief.ticker);
  const subject = normalize(belief.subject);
  const byTicker = ticker === "" ? [] : classMatching.filter((spot) => names(spot).includes(ticker));
  const bySubject = subject === "" ? [] : classMatching.filter((spot) => names(spot).includes(subject));
  if (byTicker.length > 1 || bySubject.length > 1) return undefined;
  const [fromTicker] = byTicker;
  const [fromSubject] = bySubject;
  if (fromTicker && fromSubject) return fromTicker === fromSubject ? fromTicker : undefined;
  if (fromSubject) return fromSubject;
  if (fromTicker && names(fromTicker).some((word) => wholeWord(belief.subject, word))) return fromTicker;
  return undefined;
}
