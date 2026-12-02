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

function parseCount(text: string): number | undefined {
  if (/^\d{1,2}$/.test(text)) return Number(text);
  const index = countWords.indexOf(text);
  return index < 0 ? undefined : index + 2;
}

// A number in a message with what it means. `text` is the number as written, without "$", "%" or a unit word.
// `value` is micro-USD for money, basis points for a percent, and a whole number for a count.
export type NumberKind = "money" | "percent" | "count";
export interface NumberToken {
  kind: NumberKind;
  text: string;
  value: bigint;
}

const numeral = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const moneyWords = new Set(["dollars", "dollar", "bucks", "buck"]);
// Words after a number that make it something other than US dollars: another currency, or a multiplier.
const otherUnits = new Set([
  "k", "m", "mil", "grand", "thousand", "million", "billion", "cad", "eur", "euro", "euros", "gbp", "pound", "pounds",
  "quid", "yen", "jpy", "aud", "mxn", "inr", "rupee", "rupees", "peso", "pesos", "chf", "cny", "yuan", "won", "krw",
]);
const billWords = /\b(?:split|splitting|owe|owes|owed|total|bill)\b/;

// Each word with leading and trailing punctuation removed; "$184," is "$184", "4.50." is "4.50".
function words(text: string): string[] {
  return text.toLowerCase().split(/\s+/).map((word) => word.replace(/^[("'“‘[]+/, "").replace(/[.,!?;:)\]}"'”’…]+$/, ""));
}

// The typed numbers in one message. Only these forms count:
// - money: "$184", "$184.00", "184 dollars", "184 bucks", or a bare "184" when the message says split, owe, total or bill
// - percent: "20%", "20 percent"
// - count: "split 4", "4 ways", "4 of us", "between 4", with the number in digits or a word up to twelve
// Anything else is no number at all: a sign ("-$184"), another currency ("€184", "184 CAD", "C$184"), a multiplier
// ("2k", "$1.2m"), or a number glued into a larger token ("4th", "12:30", "184k").
export function numberTokens(text: string): NumberToken[] {
  const all = words(text);
  const saysBill = billWords.test(text.toLowerCase());
  const tokens: NumberToken[] = [];
  all.forEach((word, index) => {
    const before = all[index - 1] ?? "";
    const after = all[index + 1] ?? "";
    if (/^\p{Sc}+$/u.test(before) || before === "-" || otherUnits.has(after)) return;
    const counted = before === "split" || before === "between" || after === "ways" || after === "way"
      || (after === "of" && all[index + 2] === "us");

    if (countWords.includes(word)) {
      if (counted) tokens.push({ kind: "count", text: word, value: BigInt(parseCount(word) ?? 0) });
      return;
    }
    const money = /^\$(.+)$/.exec(word)?.[1];
    if (money !== undefined) {
      const value = parseAmount(money);
      if (value !== undefined && numeral.test(money)) tokens.push({ kind: "money", text: money, value });
      return;
    }
    const percentText = /^(.+)%$/.exec(word)?.[1];
    if (percentText !== undefined) {
      const value = numeral.test(percentText) ? parsePercent(percentText) : undefined;
      if (value !== undefined) tokens.push({ kind: "percent", text: percentText, value });
      return;
    }
    if (!numeral.test(word)) return;
    if (after === "percent") {
      const value = parsePercent(word);
      if (value !== undefined) tokens.push({ kind: "percent", text: word, value });
      return;
    }
    if (counted) {
      const value = parseCount(word);
      if (value !== undefined) tokens.push({ kind: "count", text: word, value: BigInt(value) });
      return;
    }
    if (moneyWords.has(after) || saysBill) {
      const value = parseAmount(word);
      if (value !== undefined) tokens.push({ kind: "money", text: word, value });
    }
  });
  return tokens;
}

// The token a model field was copied from: same kind, same number as written. "$184" and "184" both match the money
// token "$184"; "20" and "20%" both match the percent token "20%". Nothing else matches, so a percent can't pass as a
// total, a count can't pass as a tip, and "$184.00" can't pass for "$184".
export function matchToken(tokens: readonly NumberToken[], kind: NumberKind, field: string): NumberToken | undefined {
  let text = field.trim().toLowerCase();
  if (kind === "money") text = text.replace(/^\$/, "").replace(/\s+(?:dollars?|bucks?)$/, "");
  if (kind === "percent") text = text.replace(/(?:%|\s+percent)$/, "");
  if (kind === "count") text = text.replace(/\s+ways?$/, "");
  return tokens.find((token) => token.kind === kind && token.text === text);
}
