import { assets } from "./config.ts";
import type { Instrument, PriceBelief } from "./types.ts";

function normalize(text: string): string {
  return text.replace(/^[\p{P}\s$]+|[\p{P}\s$]+$/gu, "").toLowerCase();
}

export function findAsset(subject: string): string | undefined {
  const normalized = normalize(subject);
  return Object.keys(assets).find((symbol) =>
    assets[symbol as keyof typeof assets].aliases.some((alias) => alias === normalized));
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
  const byTicker = ticker === "" ? [] : instruments.filter(({ symbol }) =>
    ticker === symbol.toLowerCase() || ticker === thousands(symbol));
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
    if (!instrument && ![symbol, thousands(symbol), name].some((word) => word && wholeWord(belief.subject, word))) {
      return undefined;
    }
    instrument = fromTicker;
  }
  return instrument?.assetClass === belief.assetClass ? instrument : undefined;
}
