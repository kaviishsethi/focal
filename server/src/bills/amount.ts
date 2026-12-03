import { MICRO_PER_CENT } from "../basket/config.ts";

const dollars = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;

// "$1,184.5" is 1184.50 dollars, in micro-USD. Anything else is not an amount; nothing is guessed.
export function parseAmount(text: string): bigint | undefined {
  const match = dollars.exec(text);
  if (!match) return undefined;
  const [, whole = "", cents = ""] = match;
  return (BigInt(whole.replaceAll(",", "")) * 100n + BigInt(cents.padEnd(2, "0"))) * MICRO_PER_CENT;
}

// Chat text as code reads it: NFKC (so fullwidth digits are digits), the Unicode minus as "-", curly apostrophes
// straight.
export function normalizeText(text: string): string {
  return text.normalize("NFKC").replace(/[−‒]/g, "-").replace(/[’‘]/g, "'");
}
