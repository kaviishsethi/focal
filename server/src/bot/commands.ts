// The exact chat words focal acts on. Anything else is just chat. "focal" is the name members say.
import { displayName } from "../wallets/api.ts";
import { botConfig } from "./config.ts";

export type Call =
  /** "call", "fade" or a 👍 with no amount: focal asks how much and buys nothing. */
  | { kind: "plain" }
  | { kind: "amount"; amountMicros: bigint }
  /** Over the typo guard. Not a spending limit. */
  | { kind: "too_big" };

/** A command is one line: text split across lines (or message parts) is chat. */
const lineBreak = /[\n\r\v\f\u0085\u2028\u2029]/;

/**
 * "call", "call 20", "call $20" or "call 7.50", case aside, on one line with only spaces between.
 * "call 20%", "call -5", "call 1e3", "call it" and "call\n20" aren't.
 */
export function parseCall(text: string): Call | undefined {
  if (lineBreak.test(text)) return;
  const match = /^call(?:[\p{Zs}\t]+\$?(\d{1,12})(?:\.(\d{1,2}))?)?$/iu.exec(text.trim());
  if (!match) return;
  const [, whole, cents = ""] = match;
  if (whole === undefined) return { kind: "plain" };
  const amountMicros = BigInt(whole) * 1_000_000n + BigInt(cents.padEnd(2, "0")) * 10_000n;
  if (amountMicros <= 0n) return;
  return amountMicros > botConfig.call.typoGuardMicros ? { kind: "too_big" } : { kind: "amount", amountMicros };
}

/** "call me sam", exactly that form, with a name the setup page would accept. */
export function parseCallMe(text: string): string | undefined {
  if (lineBreak.test(text)) return;
  const name = /^call me (.+)$/i.exec(text.trim())?.[1];
  return name === undefined ? undefined : displayName(name) ?? undefined;
}

/** 👍 in any skin tone. iMessage's thumbs-up tapback arrives as "like" and the adapter maps it here. */
export function isThumbsUp(emoji: string): boolean {
  return /^👍[\u{1F3FB}-\u{1F3FF}]?$/u.test(emoji);
}

/** "20", "$20" or "7.50" as a Call, the same typo guard as parseCall. */
function amountCall(whole: string | undefined, cents = ""): Call | undefined {
  if (whole === undefined) return { kind: "plain" };
  const amountMicros = BigInt(whole) * 1_000_000n + BigInt(cents.padEnd(2, "0")) * 10_000n;
  if (amountMicros <= 0n) return;
  return amountMicros > botConfig.call.typoGuardMicros ? { kind: "too_big" } : { kind: "amount", amountMicros };
}

const space = "[\\p{Zs}\\t]+";
const amount = `\\$?(\\d{1,12})(?:\\.(\\d{1,2}))?`;

/**
 * A call on one kind of a card's legs: "call perp", "call 20 event", "call without event" or "drop event" /
 * "drop event 20" (each keeps the perps). Plain "call" and "call 20" are parseCall's.
 */
export function parseCallOption(text: string): { call: Call; keep: "perp" | "event" } | undefined {
  if (lineBreak.test(text)) return;
  const other = (kind: string) => (kind.toLowerCase() === "perp" ? "event" : "perp");
  const dropped = new RegExp(`^drop${space}(perp|event)(?:${space}${amount})?$`, "iu").exec(text.trim());
  if (dropped) {
    const [, kind, whole, cents] = dropped;
    const call = amountCall(whole, cents);
    return call && { call, keep: other(kind!) };
  }
  const match = new RegExp(`^call(?:${space}${amount})?${space}(?:(perp|event)|without${space}(perp|event))$`, "iu").exec(text.trim());
  if (!match) return;
  const [, whole, cents, kept, without] = match;
  const call = amountCall(whole, cents);
  if (!call) return;
  return { call, keep: kept ? kept.toLowerCase() as "perp" | "event" : other(without!) };
}

/**
 * A bare amount alone on one line: "200", "$200", "200$", "7.50", "$7.50" or "7.50$", by parseCall's rules. Only the
 * loop knows whether it's a call (a reply to a card or to a how-much line), a hint or chat.
 */
export function parseAmount(text: string): Call | undefined {
  if (lineBreak.test(text)) return;
  const match = /^(\$?)(\d{1,12})(?:\.(\d{1,2}))?(\$?)$/u.exec(text.trim());
  if (!match || (match[1] && match[4])) return;
  return amountCall(match[2], match[3]);
}

/** "fade", "fade 20", "fade $20" or "fade 7.50": the other side of a card, by parseCall's rules. */
export function parseFade(text: string): Call | undefined {
  if (lineBreak.test(text)) return;
  const match = new RegExp(`^fade(?:${space}${amount})?$`, "iu").exec(text.trim());
  if (!match) return;
  return amountCall(match[1], match[2]);
}

const nonFoldTickers = new Set(["HALF", "ALL", "PART", "SOME", "IT", "THIS", "THAT", "ONE", "OUT", "UP", "NOW", "POSITION", "POSITIONS"]);

/** "fold", "close", "sell", "cash out", or the first three with a ticker: "close nvda", "sell $nvda". */
export function parseFold(text: string): { kind: "fold"; symbol?: string } | undefined {
  if (lineBreak.test(text)) return;
  const said = text.trim();
  if (new RegExp(`^cash${space}out$`, "iu").test(said)) return { kind: "fold" };
  const match = new RegExp(`^(?:fold|close|sell)(?:${space}(\\$?)([a-z][a-z0-9]{0,9}))?$`, "iu").exec(said);
  if (!match) return;
  if (match[2] === undefined) return { kind: "fold" };
  const symbol = match[2].toUpperCase();
  if (!match[1] && nonFoldTickers.has(symbol)) return undefined;
  return { kind: "fold", symbol };
}

export type SocialCommand = "bags" | "board" | "all_talk" | "rivalries" | "recap" | "receipts" | "dashboard";

const socialWords: Record<string, SocialCommand> = {
  bags: "bags", positions: "bags", "my bets": "bags", bets: "bags",
  board: "board", leaderboard: "board", score: "board", scores: "board",
  "all talk": "all_talk", alltalk: "all_talk",
  rivalries: "rivalries", rivalry: "rivalries", fades: "rivalries",
  recap: "recap", digest: "recap",
  receipts: "receipts",
  dashboard: "dashboard", portfolio: "dashboard", "my baskets": "dashboard", web: "dashboard",
};

/** One of the board commands, said alone on one line. */
export function parseSocialCommand(text: string): SocialCommand | undefined {
  if (lineBreak.test(text)) return;
  const said = text.trim().toLowerCase().replace(/[\p{Zs}\t]+/gu, " ");
  return Object.hasOwn(socialWords, said) ? socialWords[said] : undefined;
}

/** focal's name. */
const names = "focal";

const triggerPhrase = new RegExp(
  `^[\\p{Zs}\\t]*(?:@${names}\\w*[\\p{Zs}\\t,:]*)?(?:${names}|price|bet${space}on)${space}(?:that|this)[\\p{Zs}\\t]*((?:[:,.!?\\-–—][\\s\\S]*)?)$`, "iu",
);
const mention = new RegExp(`^[\\p{Zs}\\t]*@${names}\\w*(?![\\p{L}\\p{N}])([\\s\\S]*)$`, "iu");

/**
 * An ask to price a take now: "focal that", "focal this", "price this", "bet on that" (alone, or with the take after
 * a colon or dash: "price this: nvda to 200", never "price this out later"), or "@focal" before anything else.
 * "focal that" and "@focal" read the same. `take` is the words after the trigger, empty when the take is the message
 * it replies to or the one before. Commands are parsed first: "@focal board" is "board".
 */
export function parseTrigger(text: string): { take: string } | undefined {
  const rest = triggerPhrase.exec(text)?.[1] ?? mention.exec(text)?.[1];
  return rest === undefined ? undefined : { take: rest.replace(/^[\p{Zs}\t,:.!?\-–—]+/u, "").trim() };
}

/** A leading "focal", "@focal" (or a Telegram bot's "@FocalBot"), "focal," or "focal:" addressing focal; the rest is what was said. */
const address = new RegExp(`^[\\p{Zs}\\t]*(?:@${names}\\w*|${names})(?:[\\p{Zs}\\t]*[,:])?[\\p{Zs}\\t]+`, "iu");

/** The words a command is read from: "focal board" and "@focal bags" are "board" and "bags". */
export function commandText(text: string): string {
  if (lineBreak.test(text)) return text;
  const rest = text.replace(address, "");
  return rest.trim() === "" ? text : rest;
}

// ── A member's 1:1 chat with focal ───────────────────────────────────────────────────────────────────────────────────
// Everything in a DM is said to focal, so these words are commands there and only there: in a group "buy" or "back"
// alone is chat.

/**
 * A DM's way of backing its newest card: "invest 50", "buy $50", "put 50", "back 7.50", "call 20", or the verb alone
 * ("invest", "buy"), which is asked how much. The amount reads as parseCall's, with the same typo guard.
 */
export function parseInvest(text: string): Call | undefined {
  if (lineBreak.test(text)) return;
  const match = new RegExp(`^(?:invest|buy|put|back|call)(?:${space}${amount})?$`, "iu").exec(text.trim());
  return match ? amountCall(match[1], match[2]) : undefined;
}

/** A DM leverage adjustment on the latest open perp card: "2x", "5x", "2x leverage", "make it 2x". */
export function parseLeverage(text: string): number | undefined {
  if (lineBreak.test(text)) return;
  const match = /^(?:(?:make\s+it|set|use)\s+)?([1-9]|1\d|20)x(?:\s+(?:lev|leverage))?$/i.exec(text.trim());
  return match ? Number(match[1]) : undefined;
}

/** What a member can ask for about their own account in a DM, or "group_only" for a group's boards, fades and tabs. */
export type DmCommand = "portfolio" | "balance" | "dashboard" | "setup" | "access" | "help" | "receipts" | "group_only";

const dmWords: Record<string, DmCommand> = {
  portfolio: "portfolio", bags: "portfolio", positions: "portfolio", "my bets": "portfolio", bets: "portfolio",
  holdings: "portfolio", "my portfolio": "portfolio",
  balance: "balance", bal: "balance", "my balance": "balance", wallet: "balance", "what's my balance": "balance", "whats my balance": "balance",
  dashboard: "dashboard", web: "dashboard", "my baskets": "dashboard",
  "where is the dashboard": "dashboard", "where is my dashboard": "dashboard",
  "where's the dashboard": "dashboard", "where's my dashboard": "dashboard",
  "wheres the dashboard": "dashboard", "wheres my dashboard": "dashboard",
  setup: "setup", "set up": "setup", "add money": "setup", "add funds": "setup",
  "how do i add money": "setup", "how do i deposit": "setup", "help me setup": "setup",
  access: "access",
  help: "help", start: "help", commands: "help", menu: "help", "?": "help",
  receipts: "receipts",
  board: "group_only", leaderboard: "group_only", score: "group_only", scores: "group_only", "all talk": "group_only",
  alltalk: "group_only", rivalries: "group_only", rivalry: "group_only", fades: "group_only", recap: "group_only",
  digest: "group_only", tab: "group_only", tabs: "group_only", split: "group_only",
};

/** One of the DM's own words, said alone on one line; a leading "/" (Telegram's "/help", "/start") is the same word. */
export function parseDmCommand(text: string): DmCommand | undefined {
  if (lineBreak.test(text)) return;
  const said = text.trim().toLowerCase().replace(/^\//, "").replace(/[?!.]+$/, "").replace(/[\p{Zs}\t]+/gu, " ").trim();
  if (said === "" && text.trim() === "?") return "help";
  return Object.hasOwn(dmWords, said) ? dmWords[said] : undefined;
}

export type LookupKind = "catalyst" | "quote" | "research" | "catalog";
export type LookupMove = "down" | "up";

export interface LookupQuery {
  kind: LookupKind;
  subject: string;
  move?: LookupMove;
  question: string;
}

const downWords = /\b(?:dump(?:ing|ed)?|drop(?:ping|ped)?|tank(?:ing|ed)?|crash(?:ing|ed)?|down|sell(?:ing)?\s*off|selloff|fall(?:ing)?|fell|slip(?:ping|ped)?|dip(?:ping|ped)?|bleed(?:ing)?|plunge(?:d|ing)?|red|nuk(?:ing|ed))\b/i;
const upWords = /\b(?:pump(?:ing|ed)?|rip(?:ping|ped)?|rally(?:ing|ied)?|surg(?:ing|ed)|up|moon(?:ing|ed)?|spik(?:ing|ed)|jump(?:ing|ed)?|green|soar(?:ing|ed)|run(?:ning)?)\b/i;

function cleanSubject(raw: string): string | undefined {
  const cleaned = raw
    .replace(/\b(?:today|right now|rn|now|so hard|so much|all of a sudden|suddenly|lately|this week|this month)\b/gi, "")
    .replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "")
    .replace(/^(?:the|on|for|about|with|to|in|of|behind)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length > 48) return undefined;
  // Drop vague pronouns or bare chatter words.
  if (/^(?:it|this|that|everything|markets?|stuff|things|they|them)$/i.test(cleaned)) return undefined;
  return cleaned;
}

function detectMove(text: string): LookupMove | undefined {
  const down = downWords.test(text);
  const up = upWords.test(text);
  if (down && !up) return "down";
  if (up && !down) return "up";
  return undefined;
}

/**
 * Neutral factual lookup when focal is explicitly addressed: "why is nvda dumping?", "reason behind btc dump",
 * "what happened to sol?", "any news on tsla?", "where is nvda trading?", "what's btc at?", "nvda price", "fed odds".
 * Fails closed on multi-line text, vague subjects, or opinion asks (handled by stockLine).
 */
export function parseLookup(text: string): LookupQuery | undefined {
  if (lineBreak.test(text)) return;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 180) return;
  // Strip trailing question marks/punctuation for matching, keep original for the search prompt.
  const body = trimmed.replace(/[?!.\s]+$/u, "").trim();
  if (!body) return;

  // 1. "why is/did/are/was <subject> <move/doing ...>"
  const whyMove = /^why(?:'s| is| did| are| was| were)?\s+(.+?)\s+(?:so\s+)?(?:dump(?:ing|ed)?|drop(?:ping|ped)?|tank(?:ing|ed)?|crash(?:ing|ed)?|down|selling\s*off|falling|fell|slipping|dipping|bleeding|plunging|nuking|pump(?:ing|ed)?|rip(?:ping|ped)?|rally(?:ing|ied)?|surging|up|mooning|spiking|jumping|soaring|moving|red|green)\b(.*)$/i.exec(body);
  if (whyMove) {
    const subject = cleanSubject(whyMove[1]!);
    if (subject) return { kind: "catalyst", subject, move: detectMove(body), question: trimmed };
  }

  // 2. "why the <subject> dump/drop/pump/move" or "reason behind/for <subject> dump/drop/pump/move"
  const reasonMove = /^(?:what(?:'s| is) the )?(?:why the|reason (?:behind|for))\s+(?:the\s+)?(.+?)(?:\s+(?:dump|drop|crash|selloff|sell-off|dip|tank|fall|slide|pump|rip|rally|surge|spike|jump|move))?$/i.exec(body);
  if (reasonMove) {
    const subject = cleanSubject(reasonMove[1]!);
    if (subject) return { kind: "catalyst", subject, move: detectMove(body), question: trimmed };
  }

  // 3. "what happened to/with <subject>", "what's going on with <subject>", "any news on <subject>", "news on <subject>"
  const newsAsk = /^(?:what(?:'s| is)?\s+(?:happened|happening|going on|the deal|the news|the catalyst)\s+(?:to|with|on|for)|(?:any|latest)\s+news\s+(?:on|about|for)|news\s+(?:on|about)|catalyst\s+(?:for|on))\s+(.+)$/i.exec(body);
  if (newsAsk) {
    const subject = cleanSubject(newsAsk[1]!);
    if (subject) return { kind: "catalyst", subject, move: detectMove(body), question: trimmed };
  }

  // 4. Live venue quote / odds checks: "where is nvda trading", "what's nvda at", "nvda price", "price of btc", "fed odds"
  const quoteAsk = /^(?:where(?:'s| is)\s+(.+?)(?:\s+(?:trading|at))?|what(?:'s| is)\s+(.+?)\s+(?:at|trading at|priced at)|(?:price|mark)\s+(?:of|on|for)\s+(.+)|odds\s+(?:on|for|of)\s+(.+)|(\$?[a-z][a-z0-9]{0,9}|[a-z][a-z0-9 ]{1,24})\s+(?:price|mark|odds))$/i.exec(body);
  if (quoteAsk) {
    const raw = quoteAsk[1] ?? quoteAsk[2] ?? quoteAsk[3] ?? quoteAsk[4] ?? quoteAsk[5];
    const subject = raw ? cleanSubject(raw) : undefined;
    if (subject) return { kind: "quote", subject, question: trimmed };
  }
}

const dmGreeting = /^(?:hey|hi|hello|yo|sup|gm|gn|what(?:'s|s)?\s+up|how\s+are\s+you|how(?:'s|s)\s+it\s+going|who\s+are\s+you|what\s+(?:are\s+you|can\s+you\s+do))$/i;
const researchLead = /^(?:research|look\s+up|lookup|tell\s+me\s+(?:about|more\s+about)|explain|summarize|summary\s+(?:of|on)|overview\s+(?:of|on)|info\s+(?:on|about)|compare|check\s+(?:on\s+)?)(.+)$/i;
const marketOverviewAsk = /^(?:what(?:'s|s| is)\s+(?:moving|happening|going\s+on)(?:\s+(?:in\s+(?:the\s+)?)?(?:markets?|crypto|stocks?|equities|today|rn|right\s+now))?|market\s+(?:update|summary|recap|brief)|macro\s+(?:update|calendar|events?)(?:\s+this\s+week)?|any\s+(?:big\s+)?news(?:\s+today)?)$/i;
const catalogAsk = /^(?:what\s+(?:stocks?|rwas?|equities|commodities|tokens?|markets?|perps?|coins?|assets?)\s+(?:can\s+i\s+(?:trade|buy|short|long)|do\s+you\s+(?:have|support|offer)|are\s+(?:available|live|on\s+here))|what\s+can\s+i\s+(?:trade|buy|invest\s+in)(?:\s+(?:on\s+here|here))?)$/i;
const tradableAsk = /^(?:can\s+i\s+(?:buy|short|long|trade|invest\s+in)\s+(.+)|do\s+you\s+(?:have|support|offer)\s+(.+)|is\s+(.+?)\s+(?:tradable|available|supported|on\s+(?:here|focal|solana)))$/i;
const questionStart = /^(?:what(?:'s|s|\b)|who(?:'s|s|\b)|when(?:'s|s|\b)|where(?:'s|s|\b)|why(?:'s|s|\b)|how(?:'s|s|\b)|which\b|is\b|are\b|did\b|does\b|do\b|will\b|has\b|have\b|can\b)/i;

function extractResearchSubject(raw: string): string {
  const cleaned = raw
    .replace(/\b(?:earnings|revenue|guidance|catalyst|news|stock|coin|token|etf|price|today|right now|rn|now|work|works|working|mean|means|happen|happening|next|latest|recent|this week|this month)\b/gi, "")
    .replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "")
    .replace(/^(?:is|are|was|were|did|does|do|the|a|an|about|on|for|with|to|in|of|between)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length > 48 || /^(?:it|this|that|everything|stuff|things|they|them|you|me|i|we)$/i.test(cleaned)) {
    return "markets";
  }
  return cleaned;
}

/**
 * Basic research & factual questions in a 1:1 DM ("what's moving?", "research nvda", "when is nvda earnings?",
 * "tell me about xstocks", "can i trade gold?", "what stocks can i trade?"). Runs after commands, agent asks,
 * strict lookups and stockLine opinion refusals, and never swallows greetings or directional takes.
 */
export function parseDmResearch(text: string): LookupQuery | undefined {
  if (lineBreak.test(text)) return;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 220) return;
  const body = trimmed.replace(/[?!.\s]+$/u, "").trim();
  if (!body || dmGreeting.test(body)) return;

  if (catalogAsk.test(body)) {
    return { kind: "catalog", subject: "markets", question: trimmed };
  }
  const tradable = tradableAsk.exec(body);
  if (tradable) {
    const raw = tradable[1] ?? tradable[2] ?? tradable[3] ?? "";
    const subject = extractResearchSubject(raw);
    if (subject !== "markets") return { kind: "quote", subject, question: trimmed };
  }
  if (marketOverviewAsk.test(body)) {
    return { kind: "research", subject: "markets", question: trimmed };
  }
  const lead = researchLead.exec(body);
  if (lead) {
    const subject = extractResearchSubject(lead[1]!);
    return { kind: "research", subject, question: trimmed };
  }
  const wordCount = body.split(/\s+/).length;
  if (wordCount >= 3 && questionStart.test(body)) {
    const stripped = body.replace(questionStart, "").trim();
    return { kind: "research", subject: extractResearchSubject(stripped), question: trimmed };
  }
}

/** True for explicit take-pricing commands ("focal that", "price this", "bet on that"), not a plain "@focal …" mention. */
export function isExplicitPriceTrigger(text: string): boolean {
  return triggerPhrase.test(text);
}

/**
 * Whether a message is a command on a card or a board ("call 20", "fade", "fold", "board"), so it's
 * never read as a take. "call me sam" stays in the reader's window: it tells the reader who's who.
 * A bare amount is a command only by where it lands, and a tab line only by whether its names are in the group, which
 * the loop decides.
 */
export function isCommand(text: string): boolean {
  const words = commandText(text);
  return Boolean(parseCall(words) ?? parseCallOption(words) ?? parseFade(words) ?? parseFold(words) ?? parseSocialCommand(words));
}
