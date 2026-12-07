// Conversational 1:1 DM assistant for focal: handles natural conversation, greetings, follow-ups, and basic market
// research in one fast OpenAI Responses call (with web_search), while handing off directional takes to the deterministic
// Solana portfolio/basket engine and alert asks to AgentStore. Never touches wallets, balances, or trade execution.
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { extractSymbols } from "../agents/parse.ts";
import { formatMoney } from "../basket/money.ts";
import { cleanChatText } from "../basket/render.ts";
import type { Catalog } from "../basket/types.ts";
import { openAiServiceTier, readerConfig } from "../reader/config.ts";
import { newYorkDate } from "../reader/prompt.ts";
import { displayTicker, formatCatalogSummary, snapshotForSubject } from "./lookup.ts";

export interface DmTurn {
  role: "user" | "assistant";
  text: string;
}

export interface DmChatInput {
  message: string;
  history: readonly DmTurn[];
  catalog: Catalog;
  walletReady: boolean;
  now: number;
}

export type DmChatCommand = "setup" | "balance" | "portfolio" | "dashboard" | "access";

export type DmChatDecision =
  | { action: "reply"; reply: string }
  | { action: "price_take"; thesis: string; scope: "single" | "portfolio" }
  | { action: "create_agent"; agentAsk: string }
  | { action: "command"; command: DmChatCommand };

export type DmChatResponder = (input: DmChatInput) => Promise<DmChatDecision | null>;

const dmChatTimeoutMs = 15_000;
const maxReplyChars = 360;

const dmChatSchema = z.object({
  action: z.enum(["reply", "price_take", "create_agent", "command"]),
  scope: z.enum(["single", "portfolio"]).nullable(),
  command: z.enum(["setup", "balance", "portfolio", "dashboard", "access"]).nullable(),
  reply: z.string().nullable(),
  thesis: z.string().nullable(),
  agentAsk: z.string().nullable(),
});

const dmChatInstructions = [
  "You are focal — a sharp, calm, concise investing assistant in a 1:1 iMessage/Telegram chat.",
  "You help people talk through markets, answer quick research questions, track assets and alerts, and turn investing beliefs into live portfolios across US stocks, ETFs, commodities (gold, oil, silver, copper), crypto, and prediction markets.",
  "Return JSON matching: { \"action\": \"reply\" | \"price_take\" | \"create_agent\" | \"command\", \"scope\": \"single\" | \"portfolio\" | null, \"command\": \"setup\" | \"balance\" | \"portfolio\" | \"dashboard\" | \"access\" | null, \"reply\": string | null, \"thesis\": string | null, \"agentAsk\": string | null }.",
  "",
  "When to choose each action:",
  "1. action = \"command\": the user is asking for an account action/link — setting up or connecting their wallet (\"help me setup\", \"send setup link\", \"how do i get started\"), checking their cash/balance (\"how much money do i have\", \"check my balance\"), viewing their open holdings/PnL (\"what am i holding\", \"show my positions\"), opening their dashboard, or pausing/revoking access.",
  "   - Set `command` to \"setup\", \"balance\", \"portfolio\", \"dashboard\", or \"access\". Set `reply` to null.",
  "2. action = \"price_take\": the user is stating a directional investing belief, rotation/macro view, or asking to build/price a basket or trade (e.g. \"i think gold rips\", \"rotation into crypto\", \"tech rips later this month\", \"short big tech\", \"build me an ai basket\", or a follow-up like \"yeah price that\" / \"actually do gold instead\").",
  "   - Set `scope` to \"portfolio\" for any sector, theme, macro view, rotation, or multi-asset idea (e.g. \"tech rips\", \"rotation into crypto\", \"healthcare bounces\", \"ai and gold\"), and \"single\" when they clearly mean one specific asset or one specific event (e.g. \"nvda rips\", \"spy runs\", \"fed holds in january\").",
  "   - Set `thesis` to a clear, standalone 1-sentence thesis resolving any pronouns (\"it\", \"that\", \"them\") and carrying forward relevant sectors/tickers just discussed in history (e.g. if the prior turn discussed tech/NVDA/TSLA/chips and the user says \"yea i think tech rips later this month\", write \"tech and chip stocks (NVDA, TSLA, big tech) rip later this month\").",
  "   - Set `reply` to null.",
  "3. action = \"create_agent\": the user is asking you to monitor, cover, watch, or alert/text them on an asset, price level, or prediction odds.",
  "   - Set `agentAsk` to a concise standalone watch/alert request.",
  "   - Set `reply` to null.",
  "4. action = \"reply\": everything else — greetings (\"hey\", \"yo\", \"what's up\"), thanks, casual chat, questions about what focal does, follow-up questions, comparisons, earnings dates, news/catalysts, or market movers.",
  "   - Use `web_search` when current news, earnings dates, macro schedules, or market movers are needed. Skip `web_search` for simple greetings or questions already answered by the provided live catalog data.",
  "   - Set `reply` to a natural, human, concise answer (1 to 3 short sentences, lowercase, max 320 characters).",
  "   - Sound like a smart friend texting — direct, calm, zero corporate filler (never say \"how can i assist you\", \"great question\", \"happy to help\"), zero emojis, zero bullet points, zero markdown links/URLs, zero exclamation marks.",
  "   - Speak like a modern mainstream investing app: NEVER mention crypto infrastructure or wrapper names (never say solana, phoenix, jupiter, perp, spot, rwa, token-2022, onchain, or wrapper tickers like QQQx/NVDAx/GLDx — always use normal tickers like QQQ, NVDA, MSFT, SPY, GLD, GOLD).",
  "   - Ground live prices/odds strictly in `liveQuotes` provided in the input; never invent live prices, yields, or odds.",
  "   - Never give financial advice, picks, buy/sell recommendations, or price targets. If asked what to buy or whether something is a buy/bullish/bearish, stay neutral: share brief facts if helpful and say you don't make picks — they share their view and you price the portfolio.",
  "   - Never claim a trade was executed or quote a wallet balance (the app handles confirmations and balances separately).",
].join("\n");

/** Cleans model reply into focal's calm lowercase iMessage voice, blocking URLs, markdown, and advice. */
export function sanitizeDmReply(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const stripped = raw
    .replace(/\(\s*\[[^\]]+\]\([^)]+\)\s*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/[*_`#]+/g, "")
    .replace(/!+/g, ".");
  const cleaned = cleanChatText(stripped)
    .replace(/\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,?])/g, "$1")
    .trim()
    .toLowerCase();
  if (!cleaned) return null;
  if (/\b(?:buy the dip|strong buy|strong sell|price target|financial advice|you should buy|you should sell|guaranteed)\b/i.test(cleaned)) {
    return null;
  }
  if (cleaned.length <= maxReplyChars) return cleaned;
  const cut = cleaned.slice(0, maxReplyChars - 1).replace(/\s+\S*$/, "");
  return /[.…?]$/.test(cut) ? cut : `${cut}…`;
}

/** Extracts deterministic live venue quotes for any tickers/assets mentioned in the message or latest turn. */
function groundedQuotes(message: string, history: readonly DmTurn[], catalog: Catalog, now: number): string[] {
  const recent = history.slice(-2).map((turn) => turn.text).join(" ");
  const symbols = extractSymbols(`${message} ${recent}`, catalog).slice(0, 5);
  const lines: string[] = [];
  for (const symbol of symbols) {
    const snap = snapshotForSubject(symbol, catalog, now);
    if (snap.perp) lines.push(`${displayTicker(snap.perp.symbol)}: ${formatMoney(snap.perp.mark)}`);
    else if (snap.spot) lines.push(`${displayTicker(snap.spot.symbol)}: ${formatMoney(snap.spot.priceMicros)}`);
    if (snap.event && !snap.perp && !snap.spot) {
      lines.push(`${snap.event.title}: yes ${snap.event.yesCents}¢`);
    }
  }
  return lines;
}

export interface DmChatDeps {
  client: Pick<OpenAI, "responses">;
  model?: string;
}

/** Creates the live OpenAI-backed 1:1 DM conversational assistant & intent router. */
export function createDmChatResponder({ client, model = readerConfig.model }: DmChatDeps): DmChatResponder {
  return async ({ message, history, catalog, walletReady, now }) => {
    const date = newYorkDate(now);
    const liveQuotes = groundedQuotes(message, history, catalog, now);
    const payload = {
      today: date,
      walletReady,
      venues: formatCatalogSummary(catalog, now),
      liveQuotes,
      history: history.slice(-8),
      message,
    };
    const serviceTier = openAiServiceTier();
    const response = await client.responses.create({
      model,
      instructions: dmChatInstructions,
      input: JSON.stringify(payload),
      tools: [{ type: "web_search" }],
      reasoning: { effort: "low" },
      text: { format: zodTextFormat(dmChatSchema, "dm_chat") },
      max_output_tokens: 1_500,
      prompt_cache_key: "focal-dm-chat",
      ...(serviceTier ? { service_tier: serviceTier } : {}),
      store: false,
    }, { timeout: dmChatTimeoutMs });
    if (response.status !== "completed") return null;
    try {
      const parsed = dmChatSchema.safeParse(JSON.parse(response.output_text));
      if (!parsed.success) return null;
      const data = parsed.data;
      if (data.action === "command" && data.command) {
        return { action: "command", command: data.command };
      }
      if (data.action === "price_take") {
        const thesis = data.thesis?.trim() || message.trim();
        return thesis ? { action: "price_take", thesis, scope: data.scope ?? "single" } : null;
      }
      if (data.action === "create_agent") {
        const agentAsk = data.agentAsk?.trim() || message.trim();
        return agentAsk ? { action: "create_agent", agentAsk } : null;
      }
      const reply = sanitizeDmReply(data.reply);
      return reply ? { action: "reply", reply } : null;
    } catch {
      return null;
    }
  };
}
