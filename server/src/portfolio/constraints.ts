// What a belief asks for beyond its theme, read once in code from the person's own words: how many holdings, what to
// leave out ("without TSLA", "no memecoins", "ex-NVDA"), whether it only names assets, whether it asks for a portfolio
// at all, and the rules every model-written line must pass.
// The model never enforces any of this.
import type { Catalog } from "../basket/types.ts";
import { hasUnsafeModelText } from "../bot/sanitize.ts";
import { matchThemes, namedIn, resolveExclusions } from "./themes.ts";
import type { ThemeDef } from "./themes.ts";
import type { PortfolioConstraints } from "./types.ts";

export const portfolioLimits = {
  /** A requested count is kept to this range. */
  minCount: 2,
  maxCount: 6,
  /** Holdings a portfolio has when the words name no count. */
  defaultCount: 4,
  /** The most holdings a built portfolio carries (its basket's legs, plus any spot holdings). */
  maxHoldings: 5,
  /** The most event hedges on one portfolio. */
  maxEvents: 1,
  nameChars: 44,
  rationaleChars: 140,
  summaryChars: 200,
} as const;

// ---------- Counts ----------

const countWords: Readonly<Record<string, number>> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const countNumber = String.raw`(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)`;
/** A number that counts something else ("12 months", "10 percent", "50 dollars"). */
const notCountUnit = String.raw`(?!(?:months?|years?|yrs?|days?|weeks?|hours?|minutes?|quarters?|percent|pct|dollars?|usd|usdc|bucks?|k|x|times|bps)\b)`;
const holdingNoun = String.raw`(?:assets?|stocks?|names?|compan(?:y|ies)|coins?|tokens?|positions?|holdings?|legs?|picks?|tickers?|plays?|perps?|bets?|semis|chips?|etfs?)`;
const countLead = new RegExp(String.raw`\b${countNumber}(?:-|\s+)${notCountUnit}(?:[a-z][\w&.'+-]*\s+){0,4}${holdingNoun}\b`, "i");
const countAsk = new RegExp(String.raw`\b(?:top|best|pick|choose|name|list|find|give\s+me|show\s+me|build\s+me|make\s+me)\s+(?:the\s+)?${countNumber}\b(?![-%.]?\d)\s*${notCountUnit}(?=[a-z])`, "i");

/** The number of holdings asked for, as written and unclamped; undefined when the words ask for none. */
export function requestedCountRaw(text: string): number | undefined {
  const match = countLead.exec(text) ?? countAsk.exec(text);
  if (!match) return undefined;
  const count = countWords[match[1]!.toLowerCase()] ?? Number(match[1]);
  return Number.isFinite(count) && count > 0 ? count : undefined;
}

/** The number asked for, kept to 2..6; undefined when the words ask for none. */
export function requestedCount(text: string): number | undefined {
  const count = requestedCountRaw(text);
  return count === undefined ? undefined : Math.min(portfolioLimits.maxCount, Math.max(portfolioLimits.minCount, count));
}

// ---------- Exclusions ----------

/** Words after an exclusion cue that name nothing to leave out ("no more than", "no way", "without giving me"). */
const notExcluded = new Set((
  "a an the any all some more less most least big large small other others too only just also then plus with give "
  + "giving me my i we it pick show build make include includes including have has cash fees fee leverage leveraged risk "
  + "penny hype loss losses debt exposure of for to in on at way longer doubt idea matter brainer shot chance change one "
  + "need worries problem cap limit sizing sense clue thanks thank lol rush "
  // The cues themselves: a list ends where the next clause starts ("without TSLA, no prediction markets").
  + "no not without excluding exclude except minus avoid avoiding skip skipping leave leaving but"
).split(" "));
const excludeTerm = String.raw`(?!(?:${[...notExcluded].join("|")})\b)\$?[A-Za-z][A-Za-z0-9.&'’]*(?:-[A-Za-z0-9]+)?`;
const excludeSuffix = String.raw`(?:companies|stocks|names|firms|shares|coins|tokens|exposure|markets)`;
const excludeSeparator = String.raw`\s*(?:,(?=\s*${excludeTerm}(?:\s*(?:,|&|\band\b|\bor\b|\bnor\b|${excludeSuffix}\b)|[.;!?]?$))|&|\band\b|\bor\b|\bnor\b)\s*`;
const exclusionPattern = () => new RegExp(String.raw`(?<![\w-])(?:(?:without|excluding|exclude|except(?:\s+for)?|minus|other\s+than|not\s+including|avoiding|avoid|skipping|skip|leaving\s+out|leave\s+out|but\s+not|no)\b\s*|ex[-\s]+)(?:(?:any|the)\s+)?(${excludeTerm}(?:${excludeSeparator}${excludeTerm}){0,3})(?:\s+(?:companies|stocks|names|firms|shares|coins|tokens|exposure)\b)?`, "gi");
const perpExclusionCue = /\b(?:no\s+perps?|without\s+perps?|excluding\s+perps?|spot\s+only|only\s+spot|no\s+leverage|without\s+leverage)\b/i;
const shortPortfolioCue = /\b(?:short(?:ing)?|bearish|fade|bet(?:ting)?\s+against|puts?\s+on)\b/i;

/** The names in one cue's list, up to the first word that names nothing ("NVDA and give me 5" → NVDA). */
function termsOf(list: string): string[] {
  const terms: string[] = [];
  for (const raw of list.split(/\s*(?:,|&|\band\b|\bor\b|\bnor\b)\s*/i)) {
    const term = raw.trim().replace(/^\$/, "").replace(/[.,;:]+$/, "");
    if (!term || notExcluded.has(term.toLowerCase())) break;
    terms.push(term);
  }
  return terms;
}

/** What the words ask to leave out, as written ("TSLA", "memecoins"), at most six, without repeats. */
export function parseExclusions(text: string): string[] {
  const terms: string[] = [];
  for (const match of text.matchAll(exclusionPattern())) {
    for (const term of termsOf(match[1]!)) if (!terms.some((known) => known.toLowerCase() === term.toLowerCase())) terms.push(term);
  }
  return terms.slice(0, 6);
}

/** The words with every exclusion clause taken out ("semis without NVDA" → "semis"). */
export function withoutExclusions(text: string): string {
  return text.replace(exclusionPattern(), (all, list: string) => (termsOf(list).length ? " " : all))
    .replace(/\s+/g, " ").replace(/\s+([,.;])/g, "$1").replace(/[,;]\s*$/, "").trim();
}

// ---------- The theme and the name ----------

const countPrefix = new RegExp(String.raw`^${countNumber}[- ]${notCountUnit}${holdingNoun}\s+`, "i");
const trailingCountClause = new RegExp(
  String.raw`(?:[;,]\s*|\s+)(?:(?:build|make|keep|limit|trim|cut)\s+(?:the\s+|it\s+(?:to\s+)?)?(?:(?:portfolio|basket|allocation|mix)\s+)?(?:with\s+|to\s+)?|with\s+)${countNumber}(?:-|\s+)${notCountUnit}(?:[a-z][\w&.'+-]*\s+){0,2}${holdingNoun}\b.*$`,
  "i",
);

/** The theme with the request, count and exclusions taken out ("Build me a 4-asset semis + AI portfolio" → "semis + AI"). */
export function themeOf(text: string): string {
  return withoutExclusions(text)
    .replace(/^(?:hey\s+)?(?:focal|bluff)[,:]?\s+/i, "")
    .replace(/^(?:(?:i\s+)?(?:have\s+)?no\s+idea|(?:i'?m\s+)?not\s+sure|idk|honestly)[,;:\s]+/i, "")
    .replace(trailingCountClause, "")
    .replace(/^(?:(?:can|could|would)\s+you\s+|please\s+|pls\s+)*(?:build|make|create|give|put\s+together|set\s+up|construct|design|suggest|show)\s+(?:me\s+|us\s+)?(?:an?\s+|the\s+|my\s+)?/i, "")
    .replace(countPrefix, "")
    .replace(/^(?:portfolio|basket|allocation|mix)\s+(?:for|of|on|around|about|in|that\s+bets\s+on|betting\s+on)\s+(?:the\s+)?/i, "")
    .replace(/^(?:i\s+think|i\s+believe|i'?m\s+(?:bullish|long|betting)\s+on|bullish\s+on|betting\s+on|long\s+on|my\s+thesis\s+is)\s+(?:that\s+)?/i, "")
    .replace(/^(?:i\s+(?:want|wanna|would\s+like|'d\s+like)\s+to\s+)?(?:invest(?:ing)?|put\s+(?:my\s+|some\s+)?money|allocate|get\s+exposure)\s+(?:\w+\s+)?(?:in|into|on|to)\s+(?:the\s+)?/i, "")
    .replace(/\s*\b(?:portfolio|basket|allocation|mix)\b\s*/gi, " ")
    .replace(/\s+/g, " ").replace(/^[\s,:;–—-]+|[\s.!?,;:–—-]+$/g, "").trim();
}

/** A name from the belief itself: the theme, capitalised, at most 44 characters, cut at a word boundary. */
export function basketNameOf(thesis: string): string {
  const theme = themeOf(thesis) || "My portfolio";
  const name = theme[0]!.toUpperCase() + theme.slice(1);
  if (name.length <= portfolioLimits.nameChars) return name;
  const slice = name.slice(0, portfolioLimits.nameChars - 1);
  const space = slice.lastIndexOf(" ");
  const cut = (space > portfolioLimits.nameChars * 0.5 ? slice.slice(0, space) : slice).replace(/[\s,;:.–—-]+$/, "");
  return `${cut}…`;
}

/** The portfolio's name: the model's when it reads as a short title, else the matched themes', else the belief's. */
export function portfolioName(modelName: string | undefined, thesis: string, matched: readonly ThemeDef[]): string {
  const name = modelName?.replace(/\s+/g, " ").trim() ?? "";
  if (
    name
    && name.length <= portfolioLimits.nameChars
    && /^[\p{L}\p{N}][\p{L}\p{N} &'’+\-,]*$/u.test(name)
    && !hasUnsafeModelText(name)
    && cleanRationale(name)
  ) return name;
  const [first, second] = matched;
  if (first && second && `${first.label} + ${second.label}`.length <= portfolioLimits.nameChars) return `${first.label} + ${second.label}`;
  if (first) return first.label;
  return basketNameOf(thesis);
}

// ---------- What a model may say ----------

/** Claims code can't check: a figure, a return, a target, a forecast or advice. */
const unsafe = /%|\$\s*[0-9]|\b[0-9]+(?:\.[0-9]+)?\s*(?:x|bps|basis\s+points?|percent)\b|\b(?:returns?|returned|price\s+targets?|target\s+price|outperform\w*|upside|downside\s+protection|will\s+(?:rise|soar|double|triple|grow|climb|moon|rip|pump|explode|surge)|guarantee\w*|(?:should|must)\s+(?:buy|own|hold)|buy\s+now|undervalued|overvalued|cheap|risk[-\s]?free|can'?t\s+lose|sure\s+thing|to\s+the\s+moon|financial\s+advice|recommend\w*)\b/i;

/**
 * A line the model wrote, as a card shows it: one line, at most `max` characters, and empty when it states a number,
 * a return, a price target, a forecast or advice (code can't check those, so they're never shown).
 */
export function cleanRationale(text: string, max: number = portfolioLimits.rationaleChars): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line || unsafe.test(line) || hasUnsafeModelText(line)) return "";
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[,;:.]+$/, "")}…`;
}

/** The model's thesis summary: its first sentence, by the same rule as a rationale. */
export function cleanSummary(text: string): string {
  const first = /^.*?[.!?](?=\s|$)/.exec(text.replace(/\s+/g, " ").trim())?.[0] ?? text;
  return cleanRationale(first, portfolioLimits.summaryChars);
}

// ---------- Named-only and portfolio asks ----------

/** Words a list of named assets may hold besides the names: the ask, joins, counts and splits. */
const listWords = new Set((
  "a an the and or plus with of in into for me my i want would like to please just only build make create give put buy "
  + "get basket baskets portfolio portfolios mix allocation stock stocks company companies name names share shares ticker "
  + "tickers holding holdings pick picks asset assets coin coins token tokens position positions perp perps long short "
  + "bearish fade equal equally weight weighted weights split each one two three four five six seven eight nine ten focal bluff hey d"
).split(" "));

/** The request is only the assets the person named (`said`, their words for each) and nothing else: "NVDA, AMD and TSM". */
export function onlyNames(text: string, said: readonly string[]): boolean {
  if (!said.length) return false;
  let rest = ` ${text.toLowerCase()} `;
  for (const words of [...said].sort((a, b) => b.length - a.length)) rest = rest.split(words.toLowerCase()).join(" ");
  if (/\blike\b/.test(rest) && !/\b(?:i['’]d|i would|would) like\b/.test(rest)) return false;
  return (rest.match(/\p{L}+/gu) ?? []).every((word) => listWords.has(word));
}

const portfolioAsk = /\b(?:build|make|create|give|put\s+together|set\s+up|construct|design|suggest|show)\b(?:\s+[\w&+'’-]+){0,7}?\s+(?:portfolio|basket|allocation)\b/i;
const portfolioNoun = /\b(?:portfolio|basket|allocation)\s+(?:for|of|on|around|about|in|that|betting|to)\b/i;
const investAsk = /\b(?:invest(?:ing)?|allocate|exposure|diversify|diversified|position\s+(?:for|into))\b/i;
const hedgeAsk = /\bhedg(?:e|ed|es|ing)\b/i;
/** Direct directional action on a theme/sector ("short big tech", "long semis", "fade defense", "bearish on ai"). */
const directionalThemeCue = /\b(?:short(?:ing)?|long(?:ing)?|buy(?:ing)?|sell(?:ing)?|bearish|bullish|fade|bet(?:ting)?\s+(?:on|against)|puts?\s+on|calls?\s+on)\b/i;
/** Words that make a theme a broad belief rather than one asset's price call. */
const broad = /\b(?:dominat\w*|theme|thematic|sector|sectors|ecosystem|recovery|plays|names|stocks|equities|coins|tokens|infra|infrastructure|diversif\w*|secular|supercycle|boom|era|decade|cycle|wave|revolution|winners|long[-\s]term|next\s+\d+\s+(?:months|years)|over\s+the\s+next|rotat\w*|inflows?|outflows?|flows?\s+into|rebound\w*|outperform\w*|underperform\w*|bull\s+market|bear\s+market|altseason|comeback|shift\w*\s+into|mov\w*\s+into|bid\s+(?:in|for))\b/i;
/** A price target: "to 300", "$500", "100k". */
const priceTarget = /\$\s?\d|\b\d+(?:\.\d+)?k\b|\bto\s+\d/i;

/**
 * Whether the words ask for a researched portfolio: an explicit ask ("build me a portfolio for…", "a 4-asset…"), or a
 * broad belief about a theme ("AI infrastructure dominates the next 12 months", "hedge a hawkish Fed with gold") rather
 * than one asset's price call ("btc hits 100k this month") or one event ("fed cuts in december").
 */
export function isPortfolioPrompt(text: string, catalog?: Pick<Catalog, "instruments">): boolean {
  if (portfolioAsk.test(text) || portfolioNoun.test(text) || requestedCountRaw(text) !== undefined) return true;
  const exclusions = parseExclusions(text);
  const rest = withoutExclusions(text);
  // A bare list of three or more assets ("NVDA, AMD and TSM") is a portfolio of those.
  const named = catalog ? namedIn(rest, catalog) : [];
  if (named.length >= 3 && onlyNames(rest, named.map(({ said }) => said))) return true;
  const matched = matchThemes(rest);
  if (exclusions.length > 0 && (matched.length > 0 || named.length >= 2)) return true;
  if (matched.length >= 2 && !(priceTarget.test(rest) && named.length === 1)) return true;
  if (!matched.length) return false;
  if (investAsk.test(rest) || hedgeAsk.test(rest)) return true;
  if (named.length === 0 && directionalThemeCue.test(rest)) return true;
  if (!broad.test(rest)) return false;
  return !(priceTarget.test(rest) && named.length === 1);
}

/** Every constraint the words state, resolved against the catalog's assets. */
export function parseConstraints(text: string, catalog: Pick<Catalog, "instruments">): PortfolioConstraints {
  const exclusions = parseExclusions(text);
  const excludePerps = perpExclusionCue.test(text);
  const perpWords = new Set(["perp", "perps"]);
  const resolved = resolveExclusions(exclusions.filter((term) => !perpWords.has(term.toLowerCase())), catalog);
  const rest = withoutExclusions(text);
  const named = namedIn(rest, catalog).filter(({ symbol }) => !resolved.symbols.has(symbol));
  const countAsked = requestedCountRaw(text);
  const count = requestedCount(text);
  const direction = shortPortfolioCue.test(rest) ? "short" as const : undefined;
  return {
    theme: themeOf(text),
    ...count !== undefined && { count },
    ...countAsked !== undefined && { countAsked },
    exclusions,
    excludedSymbols: [...resolved.symbols],
    unresolvedExclusions: resolved.unresolved,
    excludeEvents: resolved.events,
    ...excludePerps && { excludePerps: true },
    ...direction && { direction },
    named: named.map(({ symbol }) => symbol),
    namedOnly: onlyNames(rest, named.map(({ said }) => said)),
  };
}
