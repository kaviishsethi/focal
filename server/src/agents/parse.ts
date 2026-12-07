// A member's words, read deterministically into an agent: its name ("Nvidia Analyst", "SOL Dip Watcher"), what it
// watches (catalog symbols and curated nicknames), and a price or odds trigger with the action they'd confirm. Also the
// DM's agent commands ("make focal my nvda analyst", "agents", "pause sol"), which never swallow a take, a lookup
// question or any other DM command.
import { assets, config } from "../basket/config.ts";
import { findAsset } from "../basket/instruments.ts";
import type { Catalog } from "../basket/types.ts";
import { botConfig } from "../bot/config.ts";
import { snapshotForSubject } from "../bot/lookup.ts";
import type { AgentSpec, AgentTrigger } from "./types.ts";

const NAME_MAX = 40;
const NAME_WORDS = 4;
const FOCUS_MAX = 280;
const maxSymbols = 5;
const maxActionUsd = Number(botConfig.call.typoGuardMicros / 1_000_000n);

// ---------- Its name ----------

const ACRONYMS = new Set(["ai", "ev", "evs", "etf", "etfs", "ipo", "ipos", "ml", "us", "uk", "eu", "cpi", "gdp", "fomc", "saas", "llm", "llms", "defi", "nft", "nfts"]);
const SMALL = new Set(["and", "or", "of", "on", "in", "the", "for", "to", "&"]);
/** Curated tickers said as themselves ("nvda", "sol"), which a name spells in capitals; "gold" is a word, not a ticker. */
const tickers = new Set(Object.keys(assets).map((symbol) => symbol.toLowerCase()).filter((symbol) => symbol !== "gold"));

function titleWord(word: string, first: boolean): string {
  const bare = word.toLowerCase().replace(/[^a-z]/g, "");
  if (ACRONYMS.has(bare) || tickers.has(bare)) return word.toUpperCase();
  if (/[A-Z]/.test(word.slice(1))) return word; // the member's own casing (NVDA, iPhone)
  if (!first && SMALL.has(word.toLowerCase())) return word.toLowerCase();
  return word.charAt(0).toUpperCase() + word.slice(1);
}
const titled = (text: string) => text.split(/\s+/).filter(Boolean).map((word, index) => titleWord(word, index === 0)).join(" ");

/** The subject's words, then the suffix, inside NAME_WORDS words and NAME_MAX characters. */
function capped(subject: string, suffix = ""): string {
  const room = NAME_WORDS - (suffix ? suffix.split(" ").length : 0);
  let out = "";
  for (const word of subject.split(" ").filter(Boolean).slice(0, room)) {
    const next = out ? `${out} ${word}` : word;
    if (`${next}${suffix ? ` ${suffix}` : ""}`.length > NAME_MAX) break;
    out = next;
  }
  out = out.replace(/[\s,&-]+$/, "");
  return [out, suffix].filter(Boolean).join(" ");
}

/** How a member addresses the ask itself: "make focal my", "alert me if", "watch". */
const makePrefix = /^(?:please\s+)?(?:make|let|have)\s+(?:focal|bluff)\s+(?:be\s+)?/i;
const notifyPrefix = /^(?:please\s+)?(?:(?:alert|text|ping|tell|notify|message|dm|warn)\s+me\s+(?:if|when|once)|(?:if|when|once))\s+/i;
const notifyPhrase = /\b(?:text|alert|ping|tell|notify|message|dm|warn)\s+me\b|\blet\s+me\s+know\b/i;

/** The name a beat gets with no trigger: "Nvidia Analyst", "AI & Crypto", "NVDA Analyst". */
function analystName(focus: string, symbols: readonly string[]): string {
  let text = focus.trim().replace(/[.!?]+$/, "").replace(/\s+/g, " ").replace(makePrefix, "");
  const all = /^(?:please\s+)?(?:cover|track|watch|follow|monitor|research)\s+(?:everything|all(?: things)?|anything)\s+(?:on|about|around|for|related to)\s+(.+)$/i.exec(text);
  if (all && all[1]!.split(" ").length <= 3) return capped(titled(all[1]!.replace(/^(?:the|my)\s+/i, "")), "Analyst");
  text = text
    .replace(/^(?:please\s+)?(?:(?:alert|text|ping|tell|notify|message|dm|warn)\s+me|let\s+me\s+know)\s+(?:if|when|once)\s+/i, "")
    .replace(/^(?:please\s+)?(?:(?:help me\s+)?(?:manage|run|handle|track|watch|follow|cover|monitor|research|analy[sz]e|keep an eye on|keep tabs on|look after|be)\s+)/i, "")
    .replace(/^(?:everything|all)\s+(?:on|about)\s+/i, "")
    .replace(/^(?:my|our|the|a|an)\s+/i, "")
    .replace(/\s+(?:for\s+me|moves?|is\s+moving|changes?)$/i, "")
    .replace(/\s+(?:analyst|agent|specialist|watcher|expert|desk|bot)$/i, "");
  const word = text.replace(/^\$/, "");
  const asset = !word.includes(" ") && (findAsset(word) !== undefined || symbols.some((symbol) => symbol.toLowerCase() === word.toLowerCase()));
  if (asset) {
    const symbol = symbols.find((candidate) => candidate.toLowerCase() === word.toLowerCase());
    return capped(symbol ?? titled(word), "Analyst");
  }
  return capped(titled(text)) || "Analyst";
}

/** The word a price trigger watches, as a name spells it: "sol" → "SOL", "bitcoin" → "BTC". */
function subjectSymbol(word: string): string {
  const bare = word.replace(/^\$/, "");
  return findAsset(bare) ?? (bare.length <= 5 ? bare.toUpperCase() : titled(bare));
}

function triggerName(trigger: Pick<AgentTrigger, "kind" | "direction"> & { label: string }, neutral: boolean): string {
  if (trigger.kind === "odds") return capped(titled(trigger.label), "Odds Watcher");
  const suffix = neutral ? "Price Watcher" : trigger.direction === "below" ? "Dip Watcher" : "Breakout Watcher";
  return capped(trigger.label, suffix);
}

/**
 * A short human name for an agent: "cover everything on nvidia" → "Nvidia Analyst", "be my ai & crypto desk" →
 * "AI & Crypto", "if sol drops below $190, text me to buy $50" → "SOL Dip Watcher", "if fed cut odds cross 70% text
 * me" → "Fed Cut Odds Watcher". At most four words and 40 characters.
 */
export function deriveAgentName(focus: string): string {
  const odds = readOdds(focus);
  if (odds?.subject) return triggerName({ kind: "odds", direction: odds.direction ?? "above", label: odds.subject }, false);
  const price = readPrice(focus);
  if (price) return triggerName({ kind: "price", direction: price.direction ?? "above", label: subjectSymbol(price.subject) }, price.direction === undefined);
  return analystName(focus, []);
}

// ---------- What it watches ----------

const stopWords = new Set([
  "if", "when", "once", "me", "my", "to", "on", "the", "a", "an", "be", "and", "or", "of", "in", "at", "it", "is", "are", "for",
  "text", "ping", "alert", "tell", "buy", "long", "short", "yes", "no", "odds", "make", "focal", "bluff", "watch", "track",
  "cover", "all", "everything", "drops", "below", "above", "under", "over", "hits", "breaks", "crosses", "cross", "with",
]);

const escapeRe = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wholeWord = (text: string, phrase: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(phrase)}(?![\\p{L}\\p{N}])`, "iu").exec(text);

/** The catalog symbols (and curated nicknames) a member's words name, in the order they say them. */
export function extractSymbols(text: string, catalog: Catalog): string[] {
  const found: { at: number; symbol: string }[] = [];
  const thousands = (symbol: string) => (/^k[A-Z]/.test(symbol) ? symbol.slice(1).toLowerCase() : undefined);
  for (const match of text.matchAll(/\$?[\p{L}][\p{L}\p{N}.]*/gu)) {
    const raw = match[0].replace(/\.+$/, "");
    const dollar = raw.startsWith("$");
    const word = raw.replace(/^\$/, "").toLowerCase();
    if (word.length < 2 || (!dollar && stopWords.has(word))) continue;
    const curated = findAsset(word);
    const instrument = catalog.instruments.find(({ symbol, name }) =>
      symbol.toLowerCase() === word || thousands(symbol) === word || (name !== null && !name.includes(" ") && name.toLowerCase() === word))
      ?? (curated === undefined ? undefined : catalog.instruments.find(({ symbol, name }) =>
        symbol === curated || (name !== null && assets[curated]?.aliases.some((alias) => alias === name.toLowerCase()) === true)));
    const spot = instrument ? undefined : (catalog.spots ?? []).find(({ symbol, aliases }) =>
      symbol.toLowerCase() === word || aliases.includes(word));
    const symbol = instrument?.symbol ?? spot?.symbol ?? curated;
    if (symbol) found.push({ at: match.index, symbol });
  }
  for (const { symbol, name } of catalog.instruments) {
    if (!name?.includes(" ")) continue;
    const hit = wholeWord(text, name);
    if (hit) found.push({ at: hit.index, symbol });
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map(({ symbol }) => symbol))].slice(0, maxSymbols);
}

// ---------- Its trigger ----------

const amountRe = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?`;
const belowWords = [
  String.raw`(?:drops?|dips?|falls?|sinks?|slides?|dumps?|tanks?|crashes|crash)\s+(?:back\s+)?(?:to|below|under|beneath)`,
  String.raw`(?:goes|gets|trades?|is|closes?|comes)\s+(?:back\s+)?(?:below|under|beneath)`,
  String.raw`(?:below|under|beneath)`,
  String.raw`(?:drops?|dips?|falls?|sinks?)`,
];
const aboveWords = [
  String.raw`(?:goes|gets|trades?|is|closes?|rises?|climbs?|pumps?|rips?|runs?|jumps?|moves?)\s+(?:back\s+)?(?:above|over|past|to)`,
  String.raw`(?:breaks?|crosses?)\s+(?:above|over|past|through)`,
  String.raw`(?:breaks?|tops?|clears?|exceeds?|above|over|past)`,
];
const neutralWords = [String.raw`(?:hits?|reach(?:es)?|touches|touch|crosses?|cross|gets\s+to)`];

function directionOf(said: string): "above" | "below" | undefined {
  const word = said.toLowerCase().replace(/\s+/g, " ");
  if (belowWords.some((pattern) => new RegExp(`^${pattern}$`).test(word))) return "below";
  if (aboveWords.some((pattern) => new RegExp(`^${pattern}$`).test(word))) return "above";
  return undefined;
}

/** The trade the member would confirm: "buy $50", "long $25 3x", "short 5x $20", "buy yes $20", "no $10". */
function readAction(text: string): { action: NonNullable<AgentTrigger["action"]>; start: number; end: number } | undefined {
  const match = /\b(buy|long|short|yes|no)\s+(?:(\d{1,2})\s*x\s+)?(?:(yes|no|[a-z]{2,10})\s+)?(\$|)?(\d{1,6}(?:\.\d{1,2})?)(?![\d,.]|\s*(?:%|¢|k\b|x\b|c\b|cents?\b|shares?\b|coins?\b|tokens?\b|contracts?\b))(?:\s+(?:of\s+)?(yes|no)\b)?/i.exec(text);
  if (!match) return undefined;
  const [, verb, leverageBefore, word, _dollar, amount, sideAfter] = match;
  const said = verb!.toLowerCase();
  const pick = [word, sideAfter].map((value) => value?.toLowerCase()).find((value) => value === "yes" || value === "no");
  const side = (pick ?? said) as NonNullable<AgentTrigger["action"]>["side"];
  const amountUsd = Number(amount);
  if (!(amountUsd > 0) || amountUsd > maxActionUsd) return undefined;
  const leverage = Number(leverageBefore ?? /\b(\d{1,2})\s*x\b/i.exec(text.slice(match.index + match[0].length))?.[1] ?? 1);
  const levered = (side === "long" || side === "short") && Number.isInteger(leverage) && leverage > 1 && leverage <= config.perp.maxLeverage;
  return { action: { side, amountUsd, ...levered && { leverage } }, start: match.index, end: match.index + match[0].length };
}

/** The text with the action's words blanked, so its amount is never read as a threshold. */
function withoutAction(text: string): { text: string; action?: NonNullable<AgentTrigger["action"]> } {
  const found = readAction(text);
  if (!found) return { text };
  return { text: `${text.slice(0, found.start)}${" ".repeat(found.end - found.start)}${text.slice(found.end)}`, action: found.action };
}

interface PriceRead { subject: string; direction?: "above" | "below"; value: number }

/** "sol drops below $190", "btc above $85k", "nvda hits 150": the subject word, the direction words imply, the level. */
function readPrice(focus: string): PriceRead | undefined {
  const { text } = withoutAction(focus.replace(makePrefix, ""));
  const body = text.replace(notifyPrefix, "");
  const words = [...belowWords, ...aboveWords, ...neutralWords].join("|");
  const match = new RegExp(`(\\$?[\\p{L}][\\p{L}\\p{N}.]*)?(?:\\s+(?:price|is|'s))?\\s+(${words})\\s+(?:of\\s+)?\\$?${amountRe}\\s*(k|m)?(?![\\p{L}\\p{N}%¢])`, "iu").exec(` ${body}`);
  if (!match) return undefined;
  const [, subject, said, whole, decimals, unit] = match;
  if (!subject || stopWords.has(subject.toLowerCase().replace(/^\$/, ""))) return undefined;
  const base = Number(`${whole!.replace(/,/g, "")}${decimals ? `.${decimals}` : ""}`);
  const value = base * (unit?.toLowerCase() === "k" ? 1_000 : unit?.toLowerCase() === "m" ? 1_000_000 : 1);
  if (!(value > 0) || !Number.isFinite(value)) return undefined;
  return { subject, direction: directionOf(said!), value };
}

interface OddsRead { subject: string; direction?: "above" | "below"; cents: number; outcome: "yes" | "no" }

const oddsWord = String.raw`(?:odds|chances?|probability|prob)`;

/** "fed cut odds cross 70%", "odds of a fed cut above 70¢", "chance openai ipos drops below 20%". */
function readOdds(focus: string): OddsRead | undefined {
  const { text } = withoutAction(focus.replace(makePrefix, ""));
  const body = text.replace(notifyPrefix, "").trim();
  if (!new RegExp(`\\b${oddsWord}\\b`, "i").test(body)) return undefined;
  const words = [...belowWords, ...aboveWords, ...neutralWords, String.raw`(?:go(?:es)?|get|gets|move|moves)\s+(?:above|over|below|under|to)`].join("|");
  const level = new RegExp(`\\s(${words})\\s+(\\d{1,2})(?:\\.\\d+)?\\s*(%|¢|c\\b|cents?\\b)?(?![\\p{L}\\p{N}])`, "iu").exec(` ${body}`);
  if (!level) return undefined;
  const cents = Number(level[2]);
  if (!(cents >= 1 && cents <= 99)) return undefined;
  const before = body.slice(0, Math.max(0, level.index - 1));
  const clean = (words: string | undefined) => (words ?? "")
    .replace(/^(?:(?:the|a|an)(?:\s+|$))+/i, "").replace(/\s+(?:yes|no)$/i, "").replace(/[\p{P}\s]+$/u, "").trim();
  // "fed cut odds …", else "the odds of a fed cut …".
  const subject = clean(new RegExp(`^(.+?)\\s+${oddsWord}\\b`, "i").exec(before)?.[1])
    || clean(new RegExp(`\\b${oddsWord}\\s+(?:of|on|for|that)\\s+(.+)$`, "i").exec(before)?.[1]);
  const outcome = /\bno\s+(?:odds|price|side)\b|\b(?:odds|chances?)\s+(?:of|on)\s+no\b/i.test(body) ? "no" : "yes";
  const said = level[1]!.toLowerCase().replace(/\s+/g, " ");
  const direction = directionOf(said) ?? (/\b(?:above|over)\b/.test(said) ? "above" : /\b(?:below|under)\b/.test(said) ? "below" : undefined);
  return { subject, direction, cents, outcome };
}

interface PercentMoveRead { subject: string; direction: "above" | "below"; percent: number }

/** "nvda drops 5%", "sol pumps 10%": a percent move from the live price, turned into a concrete price trigger. */
function readPercentMove(focus: string): PercentMoveRead | undefined {
  const { text } = withoutAction(focus.replace(makePrefix, ""));
  const body = text.replace(notifyPrefix, "");
  if (new RegExp(`\\b${oddsWord}\\b`, "i").test(body)) return undefined;
  const down = String.raw`(?:drops?|dips?|falls?|sinks?|slides?|dumps?|tanks?|crashes|crash|is\s+down|down)`;
  const up = String.raw`(?:rises?|climbs?|pumps?|rips?|runs?|jumps?|moves?\s+up|is\s+up|up|gains?|rallies|rally)`;
  const match = new RegExp(`(\\$?[\\p{L}][\\p{L}\\p{N}.]*)\\s+(${down}|${up})\\s+(?:by\\s+)?(\\d{1,2}(?:\\.\\d+)?)\\s*(?:%|percent\\b)`, "iu").exec(` ${body}`);
  if (!match) return undefined;
  const [, subject, said, pctStr] = match;
  if (!subject || stopWords.has(subject.toLowerCase().replace(/^\$/, ""))) return undefined;
  const percent = Number(pctStr);
  if (!(percent > 0 && percent < 95)) return undefined;
  const direction = new RegExp(`^${down}$`, "i").test(said!.trim().replace(/\s+/g, " ")) ? "below" : "above";
  return { subject, direction, percent };
}

/** USD per whole unit (a perp's mark, else a spot price), or null. */
export function livePrice(symbol: string, catalog: Catalog): number | null {
  const perp = catalog.perps.find((market) => market.symbol.toUpperCase() === symbol.toUpperCase());
  if (perp?.mark !== null && perp?.mark !== undefined && perp.mark > 0n) return Number(perp.mark) / 1_000_000;
  const spot = (catalog.spots ?? []).find((market) => market.symbol.toUpperCase() === symbol.toUpperCase());
  if (spot?.priceMicros !== null && spot?.priceMicros !== undefined && spot.priceMicros > 0n) return Number(spot.priceMicros) / 1_000_000;
  return null;
}

/**
 * What an agent watches, read from the member's words with no model: the symbols they name, then a price trigger
 * ("sol drops below $190", with "buy $50" / "short $20 5x") or an odds trigger on an open event ("fed cut odds cross
 * 70%", with "yes $20"). Anything else is an analyst beat on those symbols, or on the topic itself.
 */
export function extractAgentSpec(focus: string, catalog: Catalog, now: number): AgentSpec {
  const said = focus.trim().replace(/\s+/g, " ").slice(0, FOCUS_MAX);
  const symbols = extractSymbols(said, catalog);
  const { action } = withoutAction(said.replace(makePrefix, ""));

  const odds = readOdds(said);
  if (odds && odds.subject) {
    const event = snapshotForSubject(odds.subject, catalog, now).event;
    const symbol = event?.marketId ?? odds.subject.toLowerCase();
    const outcome = odds.outcome;
    const live = event ? (outcome === "yes" ? event.yesCents : 100 - event.yesCents) : null;
    const direction = odds.direction ?? (live !== null && live > odds.cents ? "below" : "above");
    const side = action?.side === "buy" ? outcome : action?.side;
    const trigger: AgentTrigger = {
      kind: "odds", symbol, direction, targetValue: odds.cents, outcome,
      ...action && (side === "yes" || side === "no") && { action: { side, amountUsd: action.amountUsd } },
    };
    return { name: triggerName({ ...trigger, label: odds.subject }, false), focus: said, kind: "trigger", symbols, trigger };
  }

  const price = readPrice(said);
  const watched = price && (extractSymbols(price.subject, catalog)[0] ?? symbols[0]);
  if (price && watched) {
    // A level with no direction word ("hits 150") is the side it's on from here; unpriced right now, above.
    const live = livePrice(watched, catalog);
    const direction = price.direction ?? (live !== null && live > price.value ? "below" : "above");
    const trigger: AgentTrigger = {
      kind: "price", symbol: watched, direction, targetValue: price.value,
      ...action && action.side !== "yes" && action.side !== "no" && { action },
    };
    return {
      name: triggerName({ ...trigger, label: watched }, false), focus: said, kind: "trigger",
      symbols: symbols.includes(watched) ? symbols : [watched, ...symbols].slice(0, maxSymbols), trigger,
    };
  }

  const pct = readPercentMove(said);
  const pctSymbol = pct && (extractSymbols(pct.subject, catalog)[0] ?? symbols[0]);
  if (pct && pctSymbol) {
    const live = livePrice(pctSymbol, catalog);
    if (live !== null) {
      const factor = pct.direction === "below" ? 1 - pct.percent / 100 : 1 + pct.percent / 100;
      const targetValue = Math.round(live * factor * 100) / 100;
      if (targetValue > 0) {
        const trigger: AgentTrigger = {
          kind: "price", symbol: pctSymbol, direction: pct.direction, targetValue,
          ...action && action.side !== "yes" && action.side !== "no" && { action },
        };
        return {
          name: triggerName({ ...trigger, label: pctSymbol }, false), focus: said, kind: "trigger",
          symbols: symbols.includes(pctSymbol) ? symbols : [pctSymbol, ...symbols].slice(0, maxSymbols), trigger,
        };
      }
    }
  }

  return { name: analystName(said, symbols), focus: said, kind: "analyst", symbols, trigger: null };
}

// ---------- The DM's agent commands ----------

export type AgentCommand =
  | { kind: "create"; focus: string }
  | { kind: "list" }
  | { kind: "pause" | "resume" | "delete"; query: string };

const lineBreak = /[\n\r\v\f\u0085\u2028\u2029]/;
/** A take's words ("watch nvda rip"), never a beat to cover. */
const takeWords = /\b(?:rips?|ripping|pumps?|pumping|moons?|mooning|dumps?|dumping|crash(?:es|ing)?|tanks?|tanking|cooking|cooked|sends?|sending|rall(?:y|ies)|bullish|bearish|to\s+\$?\d)\b/i;
/** A tab's words ("cover the bill", "cover me"): a group's, never an agent. */
const tabWords = /\b(?:bill|tab|dinner|lunch|rent|drinks|uber)\b/i;
const coverPerson = /^(?:cover|spot|watch|track|follow|monitor)\s+(?:me|you|us|him|her|them)\b/i;

/**
 * An agent ask in a DM, said alone on one line: "make focal my nvda analyst", "be my ai & crypto desk", "watch sol",
 * "alert me if sol drops below $190", "if fed cut odds cross 70% text me"; "agents" or "my watchers"; "pause nvda
 * analyst", "resume sol", "stop watching sol", "delete agent sol". Undefined for anything else: a take, a lookup
 * question ("why is nvda down?"), an amount or another command.
 */
export function parseAgentCommand(text: string): AgentCommand | undefined {
  if (lineBreak.test(text)) return undefined;
  const said = text.trim().replace(/\s+/g, " ");
  if (!said || said.length > FOCUS_MAX) return undefined;
  const lower = said.toLowerCase().replace(/[.!]+$/, "");

  if (/^(?:(?:list|show)\s+)?(?:my\s+)?(?:agents|watchers|alerts)$/.test(lower)) return { kind: "list" };

  const named = (pattern: RegExp, kind: "pause" | "resume" | "delete"): AgentCommand | undefined => {
    const query = pattern.exec(lower)?.[1]?.trim();
    return query ? { kind, query } : undefined;
  };
  const managed = named(/^pause\s+(?:my\s+|the\s+)?(.+)$/, "pause")
    ?? named(/^(?:resume|unpause|restart|rearm|re-arm)\s+(?:my\s+|the\s+)?(.+)$/, "resume")
    ?? named(/^(?:stop\s+(?:watching|tracking|covering)|(?:delete|remove|kill|cancel)\s+(?:my\s+|the\s+)?(?:agent|watcher|alert))\s+(?:my\s+|the\s+)?(.+)$/, "delete")
    ?? named(/^(?:delete|remove|kill|cancel|stop)\s+(?:my\s+|the\s+)?(.+?\s+(?:agent|watcher|alert|analyst))$/, "delete");
  if (managed) return managed;

  if (/^(?:please\s+)?(?:make|let|have)\s+(?:focal|bluff)\s+(?:be\s+)?(?:my|our|your|a|an|the)\s+\S/i.test(said)) return { kind: "create", focus: said };
  if (/[?]$/.test(lower)) return undefined;
  if (/^(?:please\s+)?be\s+(?:my|our)\s+\S/i.test(said)) return { kind: "create", focus: said };
  if (/^(?:please\s+)?(?:set\s+(?:up\s+)?(?:an?\s+)?(?:alert|watcher|agent))\s+(?:for|on|if|when)\s+\S/i.test(said)) return { kind: "create", focus: said };
  if (/^(?:please\s+)?(?:(?:alert|text|ping|tell|notify|message|dm|warn)\s+me|let\s+me\s+know)\s+(?:if|when|once)\s+\S/i.test(said)) return { kind: "create", focus: said };
  if (/^(?:please\s+)?(?:watch|track|cover|monitor|follow|keep\s+an\s+eye\s+on|keep\s+tabs\s+on)\s+\S/i.test(said)) {
    const beat = said.replace(/^(?:please\s+)?(?:watch|track|cover|monitor|follow|keep\s+an\s+eye\s+on|keep\s+tabs\s+on)\s+/i, "");
    if (takeWords.test(beat) || tabWords.test(beat) || coverPerson.test(said.replace(/^please\s+/i, ""))) return undefined;
    if (/^follow\s+(?:up|through|back|it|this|that)\b/i.test(said)) return undefined;
    return { kind: "create", focus: said };
  }
  if (/^(?:if|when|once)\s+\S/i.test(said) && notifyPhrase.test(said) && (readPrice(said) || readOdds(said) || readPercentMove(said))) {
    return { kind: "create", focus: said };
  }
  return undefined;
}
