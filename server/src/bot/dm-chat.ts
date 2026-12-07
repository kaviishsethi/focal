// Conversational 1:1 DM assistant for focal: handles natural conversation, greetings, follow-ups, and basic market
// research in one fast OpenAI Responses call (with web_search), while handing off directional takes to the deterministic
// Solana portfolio/basket engine and alert asks to AgentStore. Never touches wallets, balances, or trade execution.
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { extractSymbols } from "../agents/parse.ts";
import { formatPrice } from "../basket/money.ts";
import type { Catalog } from "../basket/types.ts";
import { openAiServiceTier, readerConfig } from "../reader/config.ts";
import { newYorkDate } from "../reader/prompt.ts";
import { displayTicker, formatCatalogSummary, snapshotForSubject } from "./lookup.ts";
import { sanitizeModelChatText } from "./sanitize.ts";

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
  /** Latest card priced in this DM (holdings, prices, min, payoff) so follow-ups can reference real numbers. */
  activeCard?: string;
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
  "Product facts (use these when asked about safety, custody, fees, funding, or alerts):",
  "- Custody & safety: funds stay in the user's own non-custodial wallet; focal can only trade amounts they explicitly confirm in chat.",
  "- Access control: the user can pause or revoke focal's access anytime on their access page (say \"access\").",
  "- Funding & fees: add funds via the setup link; exact pricing and fees show on each card and on the dashboard (never quote invented fee numbers).",
  "- Alerts: users can say \"agents\" to list their alerts, or \"pause <name>\" / \"delete <name>\" to pause or cancel them.",
  "",
  "When to choose each action:",
  "1. action = \"command\": the user is asking for an account action/link — setting up, connecting, or funding their wallet (\"help me setup\", \"send setup link\", \"how do i get started\", \"how do i add money\", \"how do i deposit\"), checking their cash/balance (\"how much money do i have\", \"check my balance\"), viewing their open holdings/PnL (\"what am i holding\", \"show my positions\"), opening their dashboard or withdrawing (\"where is my dashboard\", \"how do i withdraw\"), or pausing/revoking access.",
  "   - Set `command` to \"setup\", \"balance\", \"portfolio\", \"dashboard\", or \"access\". Set `reply` to null.",
  "2. action = \"price_take\": the user is stating a directional investing belief, rotation/macro view, bare sector/theme request (e.g. \"consumer staples and defensive stocks\"), direct purchase ask (e.g. \"buy $50 of apple\"), or asking to build/price/edit a basket or trade (e.g. \"i think gold rips\", \"rotation into crypto\", \"tech rips later this month\", \"short big tech\", \"build me an ai basket\", \"make it 3 stocks\", \"swap amd for intel\", \"drop nvda\", \"add gold\", or a follow-up like \"yeah price that\" / \"actually do gold instead\").",
  "   - Set `scope` to \"portfolio\" for any sector, theme, macro view, rotation, or multi-asset idea (e.g. \"tech rips\", \"rotation into crypto\", \"healthcare bounces\", \"ai and gold\", \"make it 3 stocks\"), and \"single\" when they clearly mean one specific asset or one specific event (e.g. \"nvda rips\", \"spy runs\", \"buy $50 of apple\", \"fed holds in january\").",
  "   - Set `thesis` to a clear, concise, standalone thesis in plain active voice resolving any pronouns (\"it\", \"that\", \"them\") and carrying forward relevant sectors/tickers from `history` or `activeCard` (e.g. if `activeCard` was an AI chips basket and the user says \"make it 3 stocks\", write \"3-stock ai chips basket\"). Keep single-asset takes simple and direct (e.g. \"gold rips\", \"nvda rips\", \"apple goes up\").",
  "   - Set `reply` to null.",
  "3. action = \"create_agent\": the user is asking you to monitor, cover, watch, or alert/text them on an asset, price level, or prediction odds (e.g. \"watch nvda for me\", \"let me know when sol moves\", \"text me if gold hits 4000\").",
  "   - Set `agentAsk` to a concise standalone watch/alert request (e.g. \"watch nvda\" or \"alert me if gold hits 4000\").",
  "   - Set `reply` to null.",
  "4. action = \"reply\": everything else — greetings (\"hey\", \"yo\", \"what's up\"), thanks, casual chat, questions about focal (safety, custody, fees, how it works), follow-up questions about `activeCard` (\"what's in that?\", \"why those?\", \"how much could i make?\", \"what happens if im wrong?\"), comparisons, earnings dates, news/catalysts, or market movers.",
  "   - When `activeCard` is present and the user asks about the card/basket/holdings/payoff, answer directly from `activeCard`'s real holdings, prices, minimum, and payoff. Never say you can't see the basket or ask the user to send details you already priced.",
  "   - Use `web_search` when current news, earnings dates, macro schedules, or market movers are needed. Skip `web_search` for simple greetings, product FAQ, `activeCard` questions, or questions already answered by `liveQuotes`.",
  "   - Only cite a financial figure (revenue, growth %, earnings numbers) if its date/quarter is explicitly in the search result; otherwise skip the number.",
  "   - Set `reply` to a natural, human, concise answer (1 to 3 short sentences, lowercase, max 320 characters).",
  "   - Sound like a smart friend texting — direct, calm, zero corporate filler (never say \"how can i assist you\", \"great question\", \"happy to help\", \"the provided quote\"), zero emojis, zero bullet points, zero markdown links/URLs, zero exclamation marks. Vary casual replies; do not end every reply with \"what's on your mind?\".",
  "   - Speak like a modern mainstream investing app: NEVER mention crypto infrastructure or wrapper names (never say solana, phoenix, jupiter, perp, spot, rwa, token-2022, onchain, or wrapper tickers like QQQx/NVDAx/GLDx — always use normal tickers like QQQ, NVDA, MSFT, SPY, GLD, GOLD).",
  "   - Ground live prices/odds strictly in `liveQuotes` and `activeCard`; never invent live prices, yields, or odds.",
  "   - Never give financial advice, picks, buy/sell recommendations, or price targets. If asked what to buy or whether something is a buy/bullish/bearish, stay neutral: share brief facts if helpful and say you don't make picks — they share their view and you price the portfolio.",
  "   - You have no memory of past orders or executions; never claim a trade was executed, never refer to a past order/amount, and never quote a wallet balance (the app handles confirmations and balances separately).",
].join("\n");

/** Cleans model reply into focal's calm lowercase iMessage voice, blocking URLs, domains, addresses, HTML, advice, and fake fills. */
export function sanitizeDmReply(raw: string | null | undefined): string | null {
  return sanitizeModelChatText(raw, { maxChars: maxReplyChars });
}

/** Extracts deterministic live venue quotes for any tickers/assets mentioned in the message or latest turn. */
function groundedQuotes(message: string, history: readonly DmTurn[], catalog: Catalog, now: number): string[] {
  const recent = history.slice(-2).map((turn) => turn.text).join(" ");
  const symbols = extractSymbols(`${message} ${recent}`, catalog).slice(0, 5);
  const lines: string[] = [];
  for (const symbol of symbols) {
    const snap = snapshotForSubject(symbol, catalog, now);
    if (snap.perp) lines.push(`${displayTicker(snap.perp.symbol)}: ${formatPrice(snap.perp.mark)}`);
    else if (snap.spot) lines.push(`${displayTicker(snap.spot.symbol)}: ${formatPrice(snap.spot.priceMicros)}`);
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
  return async ({ message, history, catalog, walletReady, now, activeCard }) => {
    const boundedMessage = message.slice(0, 600);
    const date = newYorkDate(now);
    const liveQuotes = groundedQuotes(boundedMessage, history, catalog, now);
    const payload = {
      today: date,
      walletReady,
      venues: formatCatalogSummary(catalog, now),
      liveQuotes,
      ...(activeCard ? { activeCard } : {}),
      history: history.slice(-8),
      message: boundedMessage,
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
