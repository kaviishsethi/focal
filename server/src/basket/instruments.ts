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

// Whole-string matches only. Any ambiguity or asset-class disagreement resolves to nothing.
export function resolveInstrument(belief: PriceBelief, instruments: readonly Instrument[]): Instrument | undefined {
  if (belief.assetClass === "other") return undefined;
  const ticker = belief.ticker === null ? "" : normalize(belief.ticker);
  const subject = normalize(belief.subject);
  const curated = findAsset(belief.subject);
  const hits = instruments.filter(({ symbol, name }) => {
    const lower = symbol.toLowerCase();
    // Phoenix lists thousand-unit tokens as kBONK, kSHIB and kPEPE.
    const thousands = /^k[A-Z]/.test(symbol) ? lower.slice(1) : undefined;
    return (ticker !== "" && (ticker === lower || ticker === thousands))
      || (subject !== "" && (subject === name?.toLowerCase() || subject === thousands))
      || symbol === curated;
  });
  const [hit] = hits;
  return hits.length === 1 && hit?.assetClass === belief.assetClass ? hit : undefined;
}
