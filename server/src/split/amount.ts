import { MICRO_PER_CENT } from "../basket/config.ts";

const dollars = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;
const percent = /^(\d{1,3})(?:\.(\d{1,2}))?%?$/;
const countWords = [
  "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
];

// "$1,184.5" is 1184.50 dollars, in micro-USD. Anything else is not an amount; nothing is guessed.
export function parseAmount(text: string): bigint | undefined {
  const match = dollars.exec(text);
  if (!match) return undefined;
  const [, whole = "", cents = ""] = match;
  return (BigInt(whole.replaceAll(",", "")) * 100n + BigInt(cents.padEnd(2, "0"))) * MICRO_PER_CENT;
}

// "20%" or "18.5" is a percent, in basis points.
export function parsePercent(text: string): bigint | undefined {
  const match = percent.exec(text);
  if (!match) return undefined;
  const [, whole = "", fraction = ""] = match;
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

// "4" or "four".
export function parseCount(text: string): number | undefined {
  if (/^\d{1,2}$/.test(text)) return Number(text);
  const index = countWords.indexOf(text.toLowerCase());
  return index < 0 ? undefined : index + 2;
}

// True when `token` occurs in `text` as a whole number or word: "18" is not in "$184", "4.5" is not in "4.50",
// and "184" is not in "184k".
export function appearsIn(text: string, token: string): boolean {
  if (!token.trim()) return false;
  const word = /[\p{L}\p{N}]/u;
  const digit = /\d/;
  for (let at = text.indexOf(token); at >= 0; at = text.indexOf(token, at + 1)) {
    const before = text[at - 1] ?? "";
    const after = text[at + token.length] ?? "";
    const glued = (mark: string, next: string) => /[.,]/.test(mark) && digit.test(next);
    if (word.test(before) || glued(before, text[at - 2] ?? "")) continue;
    if (word.test(after) || glued(after, text[at + token.length + 1] ?? "")) continue;
    return true;
  }
  return false;
}
