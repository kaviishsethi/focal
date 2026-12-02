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

function only(hits: readonly Instrument[]): Instrument | undefined {
  return hits.length === 1 ? hits[0] : undefined;
}

function wholeWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu").test(text);
}

/**
 * Ticker and subject resolve separately, on whole strings, and must agree: when only the ticker resolves, the subject
 * must still name that instrument. Any ambiguity, disagreement or asset-class mismatch resolves to nothing.
 */
export function resolveInstrument(belief: PriceBelief, instruments: readonly Instrument[]): Instrument | undefined {
  if (belief.assetClass === "other") return undefined;
  // Phoenix lists thousand-unit tokens as kBONK, kSHIB and kPEPE.
  const thousands = (symbol: string) => /^k[A-Z]/.test(symbol) ? symbol.slice(1).toLowerCase() : undefined;
  const ticker = belief.ticker === null ? "" : normalize(belief.ticker);
  const subject = normalize(belief.subject);
  const curated = findAsset(belief.subject);
  const byTicker = ticker === "" ? undefined : only(instruments.filter(({ symbol }) =>
    ticker === symbol.toLowerCase() || ticker === thousands(symbol)));
  const bySubject = subject === "" ? undefined : only(instruments.filter(({ symbol, name }) =>
    subject === name?.toLowerCase() || subject === thousands(symbol) || symbol === curated));

  let instrument = bySubject;
  if (byTicker) {
    if (bySubject && bySubject !== byTicker) return undefined;
    const { symbol, name } = byTicker;
    if (!bySubject && ![symbol, thousands(symbol), name].some((word) => word && wholeWord(belief.subject, word))) {
      return undefined;
    }
    instrument = byTicker;
  }
  return instrument?.assetClass === belief.assetClass ? instrument : undefined;
}
