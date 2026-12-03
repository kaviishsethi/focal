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

// Chat text as code reads it: NFKC (so fullwidth digits are digits), the Unicode minus as "-", curly apostrophes
// straight.
export function normalizeText(text: string): string {
  return text.normalize("NFKC").replace(/[−‒]/g, "-").replace(/[’‘]/g, "'");
}

// One word of a message, lowercase, with leading and trailing punctuation removed ("$184," is "$184", "…1111" is
// "1111"). `sentence` and
// `clause` number the sentence (ended by . ! ? ; or a line break) and the clause (also ended by , or :) it is in. A ",",
// ";" or ":" ends its word even with no space after it ("parking,dinner"), unless it sits between two digits, inside a
// number ("$1,184.50", "12:30").
export interface Word {
  text: string;
  sentence: number;
  clause: number;
  // Wrapped in parentheses, as in "($184)".
  bracketed: boolean;
}

export function wordsOf(text: string): Word[] {
  const words: Word[] = [];
  let sentence = 0;
  let clause = 0;
  for (const written of normalizeText(text).split(/\n+/)) {
    const line = written.replace(/[,;:](?=\S)/g, (mark, at: number) =>
      (/\d/.test(written[at - 1] ?? "") && /\d/.test(written[at + 1] ?? "") ? mark : `${mark} `));
    for (const raw of line.split(/\s+/).filter(Boolean)) {
      const stripped = raw.replace(/^(?:[("'“[]|\.{2,})+/, "").replace(/[.,!?;:)\]}"'”…]+$/, "");
      if (stripped) words.push({ text: stripped.toLowerCase(), sentence, clause, bracketed: /^\(/.test(raw) && /\)[.,!?;:]*$/.test(raw) });
      if (/[.!?;…]["'”)\]]*$/.test(raw)) {
        sentence += 1;
        clause += 1;
      } else if (/[,:]["'”)\]]*$/.test(raw)) {
        clause += 1;
      }
    }
    sentence += 1;
    clause += 1;
  }
  return words;
}

// A number in a message with what it means. `text` is the number as written, without "$", "%" or a unit word.
// `value` is micro-USD for money, basis points for a percent, and a whole number for a count. `role` is decided by
// code from the words around it: money is a tip when "tip", "tipped" or "gratuity" is within 3 words in its clause,
// else the bill; a percent is a tip the same way, or as "add 20%" ending its clause, else nothing in particular.
export type NumberKind = "money" | "percent" | "count";
export type NumberRole = "bill" | "tip" | "other";
export interface NumberToken {
  kind: NumberKind;
  role: NumberRole;
  text: string;
  value: bigint;
  // Index of the first word in the message, and its sentence.
  index: number;
  sentence: number;
}

const numeral = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const moneyWords = new Set(["dollars", "dollar", "bucks", "buck", "usd"]);
// Words after a number that make it something other than US dollars: another currency, or a multiplier.
const otherUnits = new Set([
  "k", "m", "mm", "bn", "mil", "grand", "thousand", "million", "billion", "euro", "euros", "pound", "pounds", "quid",
  "yen", "rupee", "rupees", "peso", "pesos", "yuan", "won", "real", "reais", "franc", "francs", "lira", "baht", "rand",
  "aed", "ars", "aud", "bdt", "bgn", "brl", "cad", "chf", "clp", "cny", "cop", "czk", "dkk", "egp", "eur", "gbp", "hkd",
  "huf", "idr", "ils", "inr", "isk", "jpy", "krw", "kwd", "mad", "mxn", "myr", "ngn", "nok", "nzd", "pen", "php", "pkr",
  "pln", "qar", "ron", "rub", "sar", "sek", "sgd", "thb", "try", "twd", "uah", "vnd", "zar",
]);
const tipWords = new Set(["tip", "tips", "tipped", "gratuity"]);
const billWords = /\b(?:split|splitting|owe|owes|owed|total|bill)\b/;
// Words a bare amount can follow ("it was 24", "split 24 with maya"); any other word before four bare digits is a name
// they end, as Bluff says a member's handle: "jordan 3333".
const amountLeads = new Set([
  "was", "is", "were", "be", "been", "came", "come", "comes", "to", "total", "totals", "totaled", "totalled", "bill",
  "billed", "cost", "costs", "paid", "pay", "owe", "owes", "owed", "for", "of", "at", "about", "around", "only", "just",
  "and", "or", "plus", "not", "but", "it's", "its", "split", "splitting", "spent", "charged", "made", "me", "us", "you",
  "them", "him", "her", "another", "extra", "add", "added", "maybe", "like", "nearly", "almost", "over", "under", "than",
]);

// Reads every number in a message. Only these forms are tokens:
// - money: "$184", "$184.00", "184 dollars", "184 bucks", "184 usd", or a bare "184" when the message says split, owe,
//   total or bill
// - percent: "20%", "20 %", "20 percent"
// - count: "split 4", "4 ways", "4 of us", "between 4", with the number in digits or a word up to twelve
// A number glued into a larger token ("4th", "12:30") is no number. A money-like number that is negative ("-$184",
// "- $184", "−$184", "($184)"), in another currency ("€184", "184 €", "184 NZD", "C$184"), multiplied ("2k", "$1.2m",
// "2 grand") or marked both as money and as a percent ("$184 %", "$20%", "20% dollars") is unsafe: the message can't be
// read for money at all. Units after a number are checked before the number is read.
function scan(text: string): { tokens: NumberToken[]; unsafe: boolean } {
  const all = wordsOf(text);
  const saysBill = billWords.test(all.map((word) => word.text).join(" "));
  const tokens: NumberToken[] = [];
  let unsafe = false;
  // A "$" amount in the message: with one, four bare digits after a name end that member's handle.
  const dollarSign = all.some((word) => /^\$\d/.test(word.text));
  const roleOf = (kind: NumberKind, start: number, end: number): NumberRole => {
    if (kind === "count") return "other";
    const clause = all[start]?.clause;
    const near = all.some((word, index) => word.clause === clause && tipWords.has(word.text)
      && index >= start - 3 && index <= end + 3);
    if (near) return "tip";
    if (kind === "money") return "bill";
    const added = all[start - 1]?.clause === clause && ["add", "plus"].includes(all[start - 1]?.text ?? "");
    return added && all[end + 1]?.clause !== clause ? "tip" : "other";
  };
  const push = (kind: NumberKind, text: string, value: bigint, index: number, end = index) =>
    tokens.push({ kind, role: roleOf(kind, index, end), text, value, index, sentence: all[index]?.sentence ?? 0 });

  all.forEach(({ text: word, bracketed }, index) => {
    const before = all[index - 1]?.text ?? "";
    const after = all[index + 1]?.text ?? "";
    const digits = /^[-+]?\$?[-+]?\d/.test(word);
    const percentAfter = after === "%" || after === "percent";
    const dollarMarked = word.startsWith("$") || moneyWords.has(percentAfter ? all[index + 2]?.text ?? "" : after);
    const percentMarked = word.endsWith("%") || percentAfter;
    if (digits && dollarMarked && percentMarked) {
      unsafe = true;
      return;
    }
    if (digits && (/^[-+]|^\$[-+]/.test(word) || before === "-" || before === "+" || bracketed
      || (/^\p{Sc}+$/u.test(before) && before !== "$") || /^\p{Sc}+$/u.test(after) || otherUnits.has(after)
      || /^\$?\d[\d,.]*(?:k|m|mm|bn|b)$/.test(word) || /\d\p{Sc}$/u.test(word))) {
      unsafe = true;
      return;
    }
    if (/^(?:\p{Sc}|[a-z]+\$)/u.test(word) && !word.startsWith("$") && /\d/.test(word)) {
      unsafe = true;
      return;
    }
    // "$ 184": a sign apart from its number is not how an amount is written.
    if (before === "$") return;
    const counted = before === "split" || before === "between" || after === "ways" || after === "way"
      || (after === "of" && all[index + 2]?.text === "us");

    if (countWords.includes(word)) {
      if (counted) push("count", word, BigInt(parseCount(word) ?? 0), index);
      return;
    }
    const money = /^\$(.+)$/.exec(word)?.[1];
    if (money !== undefined) {
      const value = parseAmount(money);
      if (value !== undefined && numeral.test(money)) push("money", money, value, index);
      return;
    }
    const percentText = /^(.+)%$/.exec(word)?.[1];
    if (percentText !== undefined) {
      const value = numeral.test(percentText) ? parsePercent(percentText) : undefined;
      if (value !== undefined) push("percent", percentText, value, index);
      return;
    }
    if (!numeral.test(word)) return;
    if (after === "percent" || after === "%") {
      const value = parsePercent(word);
      if (value !== undefined) push("percent", word, value, index, index + 1);
      return;
    }
    if (counted) {
      const value = parseCount(word);
      if (value !== undefined) push("count", word, BigInt(value), index);
      return;
    }
    const handleTail = dollarSign && !moneyWords.has(after) && /^\d{4}$/.test(word)
      && /^\p{L}[\p{L}'-]*$/u.test(before) && !amountLeads.has(before) && all[index - 1]?.clause === all[index]?.clause;
    if (handleTail) return;
    if (moneyWords.has(after) || saysBill) {
      const value = parseAmount(word);
      if (value !== undefined) push("money", word, value, index, moneyWords.has(after) ? index + 1 : index);
    }
  });
  return { tokens, unsafe };
}

export function numberTokens(text: string): NumberToken[] {
  return scan(text).tokens;
}

// True when a message has a negative, foreign or multiplied amount in it. Such a message moves no money.
export function hasUnsafeNumber(text: string): boolean {
  return scan(text).unsafe;
}

// The token a model field was copied from: same kind, same number as written, and the role code gave it when one is
// asked for. "$184" and "184" both match the money token "$184"; "20" and "20%" both match the percent token "20%".
// Nothing else matches, so a percent can't pass as a total, a count can't pass as a tip, a tip can't pass as the bill,
// and "$184.00" can't pass for "$184".
export function matchToken(
  tokens: readonly NumberToken[],
  kind: NumberKind,
  field: string,
  role?: NumberRole,
): NumberToken | undefined {
  let text = normalizeText(field).trim().toLowerCase();
  if (kind === "money") text = text.replace(/^\$/, "").replace(/\s+(?:dollars?|bucks?|usd)$/, "");
  if (kind === "percent") text = text.replace(/(?:\s*%|\s+percent)$/, "");
  if (kind === "count") text = text.replace(/\s+ways?$/, "");
  return tokens.find((token) => token.kind === kind && token.text === text && (role === undefined || token.role === role));
}
