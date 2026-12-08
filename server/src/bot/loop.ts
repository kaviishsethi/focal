// focal's chat loop, the same on every chat app: read the group, offer a card, take calls. The transport (Telegram or iMessage through messages.dev) only moves messages.
//
// What survives a restart: stored messages (a group with any newer than its last read is read again
// on start), each card and when it was posted, and each call. A call's claim and its confirmation are
// recorded together, and a call redelivered after a crash is finished under that confirmation.
// What doesn't, and fails closed: a queued line (a reply or a card not yet sent) is never resent, and
// a card whose send was ambiguous has no message to look up, so calls on it do nothing.
//
// Takes are read on a lull, a whole window at a time, and the newest that gets a basket gets a card. "focal that",
// "price this", "bet on that" or "@focal <take>" skips the lull: the take it names is read and priced at once, and
// always answered (priceNow). One message saying several things gets one thesis card (sources/intake.ts).
//
// Besides "call": "call perp" / "call 20 without event" / "drop event" (one kind of a card's legs), "fade" (the
// card's other side), "fold" (close an open basket), the boards ("bags", "board", "all talk",
// "rivalries", "recap", "receipts", every number from group-state.ts) and "dashboard" (the web link). Commands never
// reach the belief reader, and "focal board" or "@focal bags" is the command itself. A take its author walks back in the same
// window ("lmao jk") that the reader then drops has its uncalled card withdrawn: no call lands on it.
// An unthreaded call or fade after a take that got no card is answered, never put on an older card.
// A bare amount ("200", "$7.50") is a call only in reply to a card or to focal's "how much?" line on
// it; loose right after a card it gets a hint, and it never buys. A take's author who isn't set up is sent to setup
// right after their card, once a day per group, so their first call goes through.
//
// A member's 1:1 chat with focal (a DM, chatKind "dm", under its private scope dm:<app>:<target>) is their private line
// to the same proactive investing assistant (dmMessage). Everything said there is answered at once: no lull, no group
// reader window, no group pacing. A take gets its card from the PortfolioBuilder (dm.ts); "invest 50", "50" or a 👍 backs
// it through the very same call path as a group's (takeCall: the claim, the confirmation, the amount guard, setup, the
// executor), and "portfolio", "balance", "fold", "dashboard", "setup", "access" and "help" are about their own account.
// Agent asks ("make focal my nvda analyst", "if sol drops below $190, text me", "agents", "pause sol") keep the
// member's agents (agents/); an agent's alert reaches the DM through `notify`, and only ever asks them to confirm.
// Open DM positions receive proactive move/settlement check-ins in that private DM thread (`update`), while group boards,
// fades, tabs, roasts and verdicts (`announce`, `deliver`) stay strictly out of DMs and nothing of a DM reaches a group.
import { randomUUID } from "node:crypto";
import { agentChatReply, extractSymbols, parseAgentCommand } from "../agents/index.ts";
import type { AgentStore } from "../agents/index.ts";
import {
  formatMoney, config, fadeBasket, isEligiblePerp, keepOnly, marketMaxLeverage, minimumOf, previewAmount, quotePerp,
  resolveInstrument, sizeBasket, spotPricesOf,
} from "../basket/index.ts";
import type { Basket, Belief, EventLeg, OfferDecision, OfferText } from "../basket/index.ts";
import { renderBasketChatCardPng, renderChatHoldingCardPng } from "../cards/chat-cards.ts";
import { closeRef } from "../execution/close.ts";
import type { ExecutionStorage } from "../execution/storage.ts";
import type { ReceiptService } from "../receipts/index.ts";
import type { ChatWindow } from "../reader/types.ts";
import {
  formatAllTalk, formatLeaderboard, formatPortfolio, formatRivalries, formatRivalryAnnouncement, horizonDeadline,
} from "../social/index.ts";
import type { FrozenForecast, SocialStorage } from "../social/index.ts";
import {
  formatStandingsBoard, formatStandingsRecap, oneStoredLoss,
} from "../tracking/standings.ts";
import { basketSubject } from "../tracking/voice.ts";
import { ChatIdentities } from "../wallets/identities.ts";
import type { MemberWallet, WalletStorage } from "../wallets/storage.ts";
import { Cadence } from "./cadence.ts";
import { catalogWithFreshEvents } from "./catalog.ts";
import type { CatalogProvider, ReadMarkets } from "./catalog.ts";
import { isPortfolioPrompt, matchThemes, namedIn } from "../portfolio/index.ts";
import { decideTakes, prepareOffers } from "../sources/intake.ts";
import type { OfferDeps } from "../sources/intake.ts";
import type { TakeOffer } from "../sources/types.ts";
import {
  commandText, isCommand, isExplicitPriceTrigger, isThumbsUp, parseAmount, parseCall, parseCallMe, parseCallOption,
  parseDmCommand, parseDmResearch, parseFade, parseFold, parseInvest, parseLeverage, parseLookup, parseSocialCommand, parseTrigger,
} from "./commands.ts";
import type { Call, DmCommand, LookupQuery, SocialCommand } from "./commands.ts";
import { beliefPortfolio, cappedHistory, formatDmSingleCard } from "./dm.ts";
import type { PortfolioBuilder } from "./dm.ts";
import type { DmChatResponder, DmTurn } from "./dm-chat.ts";
import { botConfig } from "./config.ts";
import type { Bought, CloseOutcome, Executor, ExecutorOutcome } from "./executor.ts";
import { knownResolutions, readGroupState, readOpenPositions } from "./group-state.ts";
import { formatCatalogSummary, formatLookupReply, sanitizeCatalyst, snapshotForSubject } from "./lookup.ts";
import type { CatalystLookup } from "./lookup.ts";
import { redactGroupId } from "./sanitize.ts";
import type { CallOutcome, ChatMembers, UnfinishedCall } from "./members.ts";
import { Pacing } from "./pacing.ts";
import type { Line } from "./pacing.ts";
import { isFadeOffer, isVariant, parentOffer, variantId } from "./storage.ts";
import type { Ask, BotStorage, Card, GroupMessage } from "./storage.ts";
import { ChatSendError, isDmGroup } from "./transport.ts";
import type { ChatTransport, InboundEvent, InboundMessage, InboundReaction, InboundStart, SendOptions } from "./transport.ts";
import type {
  ExecutePaymentResult, PairBalance, PaymentService, SettlementPurpose, SplitSpec, TabApp, TabExpense, TabScope, TabSettlement,
  TabStore,
} from "../ledger/index.ts";
import { parseTabCommand } from "./tab-commands.ts";
import type { ParsedTab, TabCommand, TabEntry } from "./tab-commands.ts";
import { bankQuip, daysSince, iouLine, myTabLine, nudgeLine, splitLine, tabLines, tabsLine, waysReadback } from "./tab-voice.ts";
import type { BalanceLine, RecentTrade, ShareLine } from "./tab-voice.ts";
import { handleFallback } from "./transport.ts";
import type { ChatApp } from "../wallets/identities.ts";
import {
  balanceLine, belowMinimumLine, boughtLine, boughtSpend, dmCard, dmLines, foldLine, hintLine, howMuchLine, lines,
  noLegLine, noOfferLine, nudgeLines, offerCard, offerLine, outcomeLine, receiptsLine, stockLine, textCard,
} from "./voice.ts";
import type { SetupLines } from "./voice.ts";

/**
 * The group's tab: focal keeps who owes whom, members pay each other. Optional; without it tab lines are only kept out
 * of the reader. It never touches the trading boards or the belief receipts.
 */
export interface TabLoopDeps {
  store: TabStore;
  payments: PaymentService;
  /** The tab's own app: "demo" for the sandbox, whatever the transport is. */
  app: TabApp;
  publicUrl?: string;
  /** The debtor's newest call in this group since `sinceMs`, for the nudge's roast. Read from the bot's calls when absent. */
  recentTradeOf?: (groupId: string, memberHandle: string, sinceMs: number) => { asset: string; amountUsd: number; dayLabel: string } | null;
  /**
   * A payment readback focal posted, waiting on its payer's 👍, so the web can show it (the demo's one-tap confirm).
   * `payUrl` is the payment's receipt page when the server has one, never a page to sign on.
   */
  onPayMessage?: (info: {
    groupId: string;
    messageId: string;
    settlementId: string;
    payUrl: string | null;
    amountCents: bigint;
    payerHandle: string;
    payeeHandle: string;
    /** "tab" for "pay sam", "send" for "send sam $20". */
    purpose?: SettlementPurpose;
  }) => void;
  /** Whether a chat is positively a group (iMessage): nothing on the tab changes until it is. */
  onGroupVerified?: (groupId: string) => Promise<boolean>;
}

/** Messages before a triggered take ("focal that") that the reader sees with it. */
const triggerContext = 4;

export interface LoopDeps {
  transport: ChatTransport;
  storage: BotStorage;
  members: ChatMembers;
  identities: ChatIdentities;
  wallets: Pick<WalletStorage, "member" | "recordConfirmation">;
  executor: Executor;
  catalog: CatalogProvider;
  readBeliefs: (window: ChatWindow, now: number) => Promise<Belief[]>;
  readMarkets: ReadMarkets;
  /** `${FOCAL_PUBLIC_URL}/setup`, or undefined when FOCAL_PUBLIC_URL isn't set. An iMessage phone gets
   * it plain in the group. Any other identity gets it with a one-time token (`?t=…`) only privately:
   * see sendSetup. */
  setupUrl?: string;
  logger: Pick<Console, "info" | "warn">;
  random?: () => number;
  /**
   * Stamps each new belief's receipt: committed here at once, on Solana when receipts are live. A frozen
   * Telegram (or dedicated demo) call is stamped after its social lock, with the frozen record.
   */
  receipts?: Pick<ReceiptService, "byGroup"> & { stamp(belief: Belief, frozen?: FrozenForecast): Promise<unknown> };
  /** The social game's tables: logged beliefs, fades and roasts. Without it there's no fade. */
  social?: SocialStorage;
  /**
   * Which conversations freeze a matched event call for grading: Telegram, or the demo's own (simulated)
   * chat. Undefined leaves beliefs as receipts only, as iMessage has always been.
   */
  forecastScope?: "telegram" | "demo";
  /** Live positions, for the boards and folds; paper ones are read from the database. */
  execution?: Pick<ExecutionStorage, "openPositions" | "run" | "steps" | "closedPositions">;
  /** FOCAL_PUBLIC_URL, for the board's and the receipts' links. */
  publicUrl?: string;
  /** A group's board key (groupShareToken), carried on its board link as `?k=`: the board is a 404 without it. */
  shareToken?: (groupId: string) => string;
  /** Optional neutral catalyst lookup (e.g. web search) for "@focal why is X dumping?" asks. */
  lookupCatalyst?: CatalystLookup;
  /** Optional conversational 1:1 DM assistant & intent router (greetings, follow-ups, research, take routing). */
  dmChat?: DmChatResponder;
  /** The demo sandbox: every read and every line at once, with no lull, delay or typing. Off in production. */
  instant?: boolean;
  /** The group's tab (TabLoopDeps). */
  tabs?: TabLoopDeps;
  /**
   * Prices a DM's take: its beliefs and the portfolio (basket) a card offers. The group's pipeline (readBeliefs,
   * prepareOffers, decideTakes) when absent.
   */
  portfolioBuilder?: PortfolioBuilder;
  /** A wallet's USDC, for a DM's "balance". Null when it can't be read; without it, "balance" points at the dashboard. */
  balance?: (walletId: string) => Promise<bigint | null>;
  /** The members' agents, kept from their DM's agent asks. Without it those words are a take like any other. */
  agents?: AgentStore;
}

/** Formats a micro-USD shortfall as a clean /setup?fund=<usd> URL prefilling the AddFunds sheet. */
export function fundUrl(setupUrl: string | undefined, amountMicros?: bigint): string | undefined {
  if (!setupUrl) return undefined;
  const base = setupUrl.replace(/\/+$/, "");
  if (amountMicros === undefined || amountMicros <= 0n) return `${base}?fund=25`;
  const cents = (amountMicros + 9_999n) / 10_000n;
  const clamped = cents < 100n ? 100n : cents > 9_999_900n ? 9_999_900n : cents;
  const dollars = clamped / 100n;
  const rem = clamped % 100n;
  const amount = rem === 0n ? String(dollars) : `${dollars}.${String(rem).padStart(2, "0")}`;
  return `${base}?fund=${amount}`;
}

/** Whether a leg's symbol is the ticker a member typed: "nvda" names NVDA and the tokenized NVDAx alike. */
function saysTicker(symbol: string, ticker: string): boolean {
  const lower = symbol.toLowerCase();
  return lower === ticker || (symbol.endsWith("x") && lower.slice(0, -1) === ticker);
}

export function createChatLoop({
  transport, storage, members, identities, wallets, executor, catalog, readBeliefs, readMarkets,
  setupUrl, logger, random = Math.random, receipts, social, forecastScope, execution, publicUrl, shareToken,
  lookupCatalyst, dmChat, instant = false, tabs, portfolioBuilder, balance, agents,
}: LoopDeps) {
  const { app } = transport;
  const pacing = new Pacing(transport, random, { instant });
  const frozen = forecastScope === undefined ? undefined : social;
  const freezesHere = frozen !== undefined && (forecastScope === "demo" || transport.app === "telegram");
  const boardLink = (url: string, groupId: string) =>
    `${url}/g/${encodeURIComponent(groupId)}${shareToken ? `?k=${encodeURIComponent(shareToken(groupId))}` : ""}`;
  const pendingStock = new Set<string>();
  /** Bounded per-DM recent conversation turns (user + assistant) for natural multi-turn follow-ups. */
  const dmTurns = new Map<string, DmTurn[]>();
  /** Latest priced card text per DM so follow-up questions ("what's in that?", "why those?") see real numbers. */
  const dmCards = new Map<string, string>();
  const maxDmTurns = 10;
  const maxDmChatsTracked = 500;
  function rememberDmTurn(groupId: string, role: DmTurn["role"], text: string): void {
    const clean = text.trim();
    if (!clean) return;
    let turns = dmTurns.get(groupId);
    if (!turns) {
      if (dmTurns.size >= maxDmChatsTracked) {
        const oldest = dmTurns.keys().next().value;
        if (oldest !== undefined) dmTurns.delete(oldest);
      }
      turns = [];
      dmTurns.set(groupId, turns);
    }
    turns.push({ role, text: clean.slice(0, 400) });
    if (turns.length > maxDmTurns) turns.splice(0, turns.length - maxDmTurns);
  }
  function rememberDmCard(groupId: string, cardText: string): void {
    const clean = cardText.trim();
    if (!clean) return;
    if (!dmCards.has(groupId) && dmCards.size >= maxDmChatsTracked) {
      const oldest = dmCards.keys().next().value;
      if (oldest !== undefined) dmCards.delete(oldest);
    }
    dmCards.set(groupId, clean.slice(0, 600));
  }
  /** Calls this process is running, by event, so a redelivery while one runs never resumes it. */
  const running = new Set<string>();
  /** Cards reserved and not yet sent, by offer, to their group: an unthreaded call waits for them. */
  const queuedCards = new Map<string, string>();
  /** Message IDs of proactive alerts sent via notify() (agent alerts) so replies never hit unrelated cards. */
  const alertMessageIds = new Set<string>();
  const recordAlertMessage = (id: string | undefined) => {
    if (!id) return;
    alertMessageIds.add(id);
    if (alertMessageIds.size > 500) {
      const oldest = alertMessageIds.values().next().value;
      if (oldest !== undefined) alertMessageIds.delete(oldest);
    }
  };
  /** Rolling 15-min LLM rate limiter across DM handles and group chats (pruned on sweep to stay bounded). */
  const rateCalls = new Map<string, number[]>();
  const rateWindowMs = 15 * 60_000;
  const dmRateMax = 25;
  const groupUserRateMax = 5;
  const groupChatRateMax = 20;
  const maxRateBuckets = 2_000;
  const checkBucket = (key: string, max: number, now: number): boolean => {
    const recent = (rateCalls.get(key) ?? []).filter((at) => now - at < rateWindowMs);
    if (recent.length >= max) {
      rateCalls.set(key, recent);
      return false;
    }
    if (!rateCalls.has(key) && rateCalls.size >= maxRateBuckets) {
      const oldest = rateCalls.keys().next().value;
      if (oldest !== undefined) rateCalls.delete(oldest);
    }
    recent.push(now);
    rateCalls.set(key, recent);
    return true;
  };
  const checkDmRateLimit = (handle: string, now: number): boolean => checkBucket(`dm:${handle}`, dmRateMax, now);
  const checkGroupRateLimit = (groupId: string, handle: string, now: number): boolean => {
    const userKey = `gu:${groupId}:${handle}`;
    const chatKey = `gc:${groupId}`;
    const userRecent = (rateCalls.get(userKey) ?? []).filter((at) => now - at < rateWindowMs);
    const chatRecent = (rateCalls.get(chatKey) ?? []).filter((at) => now - at < rateWindowMs);
    if (userRecent.length >= groupUserRateMax || chatRecent.length >= groupChatRateMax) {
      rateCalls.set(userKey, userRecent);
      rateCalls.set(chatKey, chatRecent);
      return false;
    }
    checkBucket(userKey, groupUserRateMax, now);
    checkBucket(chatKey, groupChatRateMax, now);
    return true;
  };
  const pruneRateBuckets = (now: number) => {
    for (const [key, times] of rateCalls) {
      const recent = times.filter((at) => now - at < rateWindowMs);
      if (recent.length) rateCalls.set(key, recent);
      else rateCalls.delete(key);
    }
  };
  const maxLlmInputChars = 600;
  const labels = [...catalog.prepareBelief ? [] : [botConfig.recordedPricesLabel], ...executor.label ? [executor.label] : []];
  const send = (groupId: string, text: string, options: SendOptions = {}): Line =>
    (signal) => transport.send(groupId, text, options, signal);

  /**
   * The member's own stored message a belief came from, when it is theirs and original. A forward, a
   * caption or an imported take has no attributable source, so it can't be frozen or answered in place.
   */
  function sourceOf(belief: Belief): { messageId: string; topicId?: number } | undefined {
    const messageId = belief.messageIds[0];
    if (!messageId) return undefined;
    const row = storage.db.prepare(`
      SELECT messageId, memberId, topicId, original FROM messages WHERE groupId = ? AND messageId = ?
    `).get(belief.groupId, messageId);
    if (!row || Number(row.original) !== 1 || String(row.memberId) !== belief.memberId) return undefined;
    return { messageId: String(row.messageId), ...row.topicId === null ? {} : { topicId: Number(row.topicId) } };
  }

  /**
   * The event leg a belief's frozen call names, when the card has exactly one for it. An event take
   * names its own leg; a price take can freeze only when its whole basket is an event target. Anything
   * with a perp, no event, or more than one possible event leg fails closed and stays an ungraded receipt.
   */
  function frozenLeg(belief: Belief, basket: Basket | undefined) {
    if (!basket) return undefined;
    if (belief.kind === "price" && !basket.legs.every((leg) => leg.kind === "event")) return undefined;
    const events = basket.legs.filter((leg): leg is EventLeg => leg.kind === "event");
    if (!events.length) return undefined;
    const tagged = events.filter((leg) => leg.beliefId === belief.id);
    if (tagged.length === 1) return tagged[0];
    if (tagged.length > 1) return undefined;
    if (basket.belief.id !== belief.id) return undefined;
    const untagged = events.filter((leg) => leg.beliefId === undefined);
    return untagged.length === 1 ? untagged[0] : undefined;
  }

  /** Locks one newly logged belief when it names a real event market and its source is before cutoff. */
  function freeze(belief: Belief, basket: Basket | undefined, now: number): FrozenForecast | undefined {
    if (!freezesHere || !frozen) return undefined;
    const leg = frozenLeg(belief, basket);
    if (!leg || leg.marketId.trim() === "" || leg.closesAt <= now) return undefined;
    const source = sourceOf(belief);
    if (!source) return undefined;
    const call: FrozenForecast = {
      beliefId: belief.id, groupId: belief.groupId, memberId: belief.memberId,
      marketId: leg.marketId, marketTitle: leg.title.trim() || leg.eventTitle.trim() || leg.description.trim(),
      side: leg.outcome, cutoffAt: leg.closesAt, ruleVersion: 1, lockedAt: now, ...source,
    };
    try {
      return frozen.lockForecast(call) ? call : undefined;
    } catch {
      logger.warn("frozen call lock failed", { groupId: belief.groupId, beliefId: belief.id });
      return undefined;
    }
  }

  /** A newly logged belief's receipt: frozen ones after their lock, everything else as before. */
  function stampBeliefs(beliefs: readonly Belief[], locked?: ReadonlyMap<string, FrozenForecast>): void {
    if (!receipts) return;
    for (const belief of beliefs) {
      const frozenCall = locked?.get(belief.id);
      const stamped = frozenCall ? receipts.stamp(belief, frozenCall) : receipts.stamp(belief);
      void stamped.catch(() => logger.warn("belief receipt failed", { groupId: belief.groupId, beliefId: belief.id }));
    }
  }

  /** Posts lines answering a member, promptly, and resolves to the last posted ID. */
  function answer(groupId: string, topicId: number | undefined, texts: readonly (readonly [string, SendOptions])[]): Promise<string> {
    let posted = "";
    let failure: unknown;
    return pacing.enqueue(groupId, topicId, texts.map(([text, options]) => async (signal: AbortSignal) => {
      posted = await transport.send(groupId, text, options, signal);
    }), (error) => { failure = error ?? new Error("Chat send failed"); }, { prompt: true }).then(() => {
      if (failure !== undefined) throw failure;
      return posted;
    });
  }

  /** Posts lines in the background; a failure is logged, never retried. */
  function post(groupId: string, texts: readonly (readonly [string, SendOptions])[]): void {
    void answer(groupId, texts[0]?.[1].topicId, texts).catch(() => {
      if (!pacing.stopped) logger.warn("reply failed", { groupId });
    });
  }

  const tabFlow = tabs && createTabFlow({
    tabs, chatApp: app, members, logger, answer,
    recentTrade: tabs.recentTradeOf ?? recentCall,
    setup: (groupId, topicId, replyTo, handle, say) => setupTexts(groupId, topicId, replyTo, handle, say),
  });

  /**
   * The member's newest call in this group since `sinceMs`: what it was on, its amount and the weekday, for the nudge's
   * roast. Fades and legs count; folds don't. Null when there's none or it can't be read.
   */
  function recentCall(groupId: string, handle: string, sinceMs: number): { asset: string; amountUsd: number; dayLabel: string } | null {
    try {
      const member = identities.member(app, handle) ?? handle;
      const row = storage.db.prepare(`
        SELECT c.offer_id, c.at, m.amount_micros FROM chat_calls c
        JOIN money_confirmations m ON m.id = c.confirmation_id JOIN offers o ON o.id = c.offer_id
        WHERE o.groupId = ? AND c.handle = ? AND c.at >= ? AND c.outcome IN ('done', 'ambiguous')
        ORDER BY c.at DESC, c.rowid DESC LIMIT 1
      `).get(groupId, member, sinceMs);
      const basket = row && storage.basket(String(row.offer_id));
      if (!row || !basket) return null;
      const subject = basketSubject(basket);
      return {
        asset: "ticker" in subject ? subject.ticker : subject.bet,
        amountUsd: Number(row.amount_micros) / 1_000_000,
        dayLabel: new Date(Number(row.at)).toLocaleDateString("en-US", { weekday: "long" }).toLowerCase(),
      };
    } catch {
      return null;
    }
  }

  // A group's cap counts only groups' offers; a DM's, only its own (dm.ts).
  const offerDeps: OfferDeps = {
    catalog, readMarkets, history: (memberId) => cappedHistory(storage.scopedHistory(memberId), false, Date.now()),
    warn: (text, context) => logger.warn(text, context),
  };
  const dmHistory = (memberId: string) => cappedHistory(storage.scopedHistory(memberId), true, Date.now());
  const buildPortfolio = portfolioBuilder ?? beliefPortfolio({ catalog, readMarkets, readBeliefs, warn: offerDeps.warn });
  /** A card in this chat app's format, with its cue (fade only where there's a social game), or undefined when too long. */
  const cardOf = (text: OfferText) =>
    (transport.cardFormat === "html" ? offerCard : textCard)(text, labels, social !== undefined);

  /** Every reply about a call carries the executor's label ("paper mode. no real money moves."). */
  const callText = (text?: string) => [text, executor.label].filter(Boolean).join("\n");

  const cadence = new Cadence(async (groupId, readAt) => {
    const stored = storage.window(groupId, readAt);
    if (stored.messages.length === 0) return;
    // Names are resolved when read, so a name given later applies to the whole window. A member's
    // typed command ("fade 10", "board") is stored like any message but is never a take, so the reader
    // never sees it; a forwarded one is chatter like any forward.
    const { through: _through, typed, ...read } = stored;
    const nameOf = members.names(app, groupId);
    const window: ChatWindow & { messages: typeof stored.messages } = { ...read, messages: stored.messages.flatMap((message) =>
      typed.has(message.messageId) && isTypedCommand(groupId, message) ? []
        : [{ ...message, memberName: nameOf(message.memberId) }]) };
    if (window.messages.length === 0) {
      storage.recordRead(groupId, app, stored.through);
      return;
    }

    const beliefs = await readBeliefs(window, readAt);
    const now = Date.now();
    storage.recordRead(groupId, app, stored.through);
    withdrawRetracted(groupId, window.messages, beliefs);
    // Re-reads are judged against beliefs stored by earlier reads, so two takes in this read can share a topic.
    const rereads = new Set(beliefs.filter((belief) => belief.kind === "event" && storage.isEventReread(belief)));
    const newBeliefs = beliefs.filter((belief) => !rereads.has(belief) && storage.addBelief(belief, now));
    if (pacing.stopped || newBeliefs.length === 0) return;
    if (!freezesHere) stampBeliefs(newBeliefs);
    const positions = new Map(window.messages.map((message, index) => [message.messageId, index]));
    const sources = new Map(newBeliefs.flatMap((belief) => {
      const index = positions.get(belief.messageIds[0] ?? "");
      const source = index === undefined ? undefined : window.messages[index];
      return source === undefined || index === undefined ? [] : [[belief.id, { index, source }] as const];
    }));
    const located = newBeliefs.filter((belief) => sources.has(belief.id));
    const prepared = await prepareOffers(located, offerDeps, now);
    if (pacing.stopped) return;

    // No awaits from here to the reservation, so history can't change between deciding and reserving.
    const decisionAt = catalog.prepareBelief ? Date.now() : now;
    const { decided, offers } = decideTakes(located, prepared, offerDeps, decisionAt);
    const candidates = offers.flatMap((offer) => {
      const [primary] = offer.beliefs as [Belief];
      const source = sources.get(primary.id)!;
      const card = cardOf(offer.text);
      if (card === undefined) {
        logger.warn("offer card too long", { groupId, beliefId: primary.id });
        return [];
      }
      return [{ ...source, offer, card }];
    });
    candidates.sort((a, b) => b.index - a.index);
    const locked = logBeliefs(newBeliefs, decided, catalog.forTime(now));
    if (freezesHere) stampBeliefs(newBeliefs, locked);

    const chosen = candidates[0];
    if (chosen) postOffer(groupId, chosen.source, chosen.offer, chosen.card, false);
  }, (groupId) => logger.warn("belief read failed", { groupId }), { instant });

  /**
   * Reserves an offer and posts it: the offer line, the chat line, then the card as a reply to the take (and the take's
   * author sent to setup after it, once a day). Synchronous up to the reservation, so a caller that decided the offer
   * without awaiting reserves it on the history it was decided on. `prompt` for an offer a member asked for.
   */
  function postOffer(
    groupId: string, source: GroupMessage & { memberName: string }, offer: TakeOffer, card: string, prompt: boolean,
  ): void {
    // A DM's card is all there is: no offer or chat line before it, and its setup nudge is the DM's.
    const dm = isDmGroup(groupId);
    // The reply quotes the take's words when they're only part of its message; a plain reply already shows a whole one.
    const { quote } = offer.basket.belief;
    const quoted = quote !== source.text && source.text.includes(quote) ? { quote } : {};
    const offerId = randomUUID();
    // Reserve synchronously so other groups see this offer while its messages are queued.
    storage.reserveOffer(offerId, offer.basket);
    queuedCards.set(offerId, groupId);
    const { topicId } = source;
    let cardAttempted = false;
    void pacing.enqueue(groupId, topicId, [
      ...(dm ? [] : [offerLine, ...offer.text.chatLines]).map((line) => send(groupId, line, { topicId })),
      async (signal) => {
        cardAttempted = true;
        let posted: string;
        try {
          let imagePng: Uint8Array | undefined;
          if (transport.app === "imessage") {
            try {
              const rendered = renderBasketChatCardPng(offer.basket, {
                minMicros: minimumOf(offer.basket),
                investMicros: offer.text.card.amountMicros,
                canFade: !dm && social !== undefined,
              });
              if (rendered) imagePng = rendered;
            } catch {
              // Card image rendering never blocks delivering the text card.
            }
          }
          posted = await transport.send(groupId, card, {
            topicId, replyTo: source.messageId, html: transport.cardFormat === "html", ...quoted,
            ...(imagePng ? { imagePng } : {}),
          }, signal);
          storage.recordCard(offerId, posted, Date.now());
        } catch (error) {
          // Only a refused card can be released: an ambiguous one may be in the chat.
          if (error instanceof ChatSendError && !error.ambiguous) cardAttempted = false;
          throw error;
        } finally {
          queuedCards.delete(offerId);
        }
        // Inside the card's turn in the queue, so the nudge's lines are queued after the card and a flush waits for them.
        await nudge(groupId, topicId, posted, source);
        if (dm && !executor.label) {
          const perp = offer.basket.legs.find((leg) => leg.kind === "perp" && leg.leverage === 1);
          if (perp && perp.kind === "perp") {
            const perpMkt = catalog.forTime(Date.now()).perps.find((m) => m.symbol === perp.symbol);
            const maxLev = perpMkt ? marketMaxLeverage(perpMkt) : config.perp.maxLeverage;
            const investUsd = offer.text.card.amountMicros / 1_000_000n;
            await transport.send(
              groupId,
              `want leverage on ${perp.symbol.toLowerCase()}? reply 2x (up to ${maxLev}x), or say invest ${investUsd}`,
              { replyTo: posted },
              signal,
            ).catch(() => {});
          }
        }
      },
    ], () => {
      queuedCards.delete(offerId);
      if (!cardAttempted) storage.releaseOffer(offerId);
      if (!pacing.stopped) logger.warn("offer send failed", { groupId, offerId });
    }, { prompt });
  }

  /**
   * "focal that", "price this", "@focal …": the take read and priced now, not on the next lull. The take is the
   * trigger's own words after it when there are any, else the message it replies to, else the last message before
   * it; the reader sees it with up to four messages before it, and only beliefs from it count. Always answered: a
   * card, or one line saying why not.
   */
  async function priceNow(event: InboundMessage, take: string): Promise<void> {
    const { groupId, topicId } = event;
    const reply = (text: string) => post(groupId, [[text, { replyTo: event.messageId, topicId }]]);
    const now = Date.now();
    const nameOf = members.names(app, groupId);
    const { messages, typed } = storage.window(groupId, now);
    const said = messages.flatMap((message) => message.messageId === event.messageId
      || (typed.has(message.messageId) && isTypedCommand(groupId, message)) ? [] : [{ ...message, memberName: nameOf(message.memberId) }]);
    const self = {
      messageId: event.messageId, memberId: event.handle, memberName: nameOf(event.handle), text: take.slice(0, maxLlmInputChars), at: event.at,
      replyTo: event.replyTo, topicId,
    };
    const index = take ? said.length
      : event.replyTo !== undefined ? said.findIndex((message) => message.messageId === event.replyTo)
      : said.length - 1;
    const target = take ? self : said[index];
    if (!target) return reply(lines.noTarget);
    const window: ChatWindow = { groupId, messages: [...said.slice(Math.max(0, index - triggerContext), index), target] };
    let beliefs: Belief[];
    try {
      beliefs = (await readBeliefs(window, now)).filter((belief) => belief.messageIds[0] === target.messageId);
    } catch {
      logger.warn("belief read failed", { groupId });
      return reply(lines.readFailed);
    }
    if (!beliefs.length) return reply(lines.noTake);
    // A belief an earlier read stored already keeps its receipt; repeats are the decision's to refuse.
    const fresh = beliefs.filter((belief) => storage.addBelief(belief, now));
    if (!freezesHere) stampBeliefs(fresh);
    const prepared = await prepareOffers(beliefs, offerDeps, now);
    if (pacing.stopped) return;
    // No awaits from here to the reservation.
    const { decided, offers } = decideTakes(beliefs, prepared, offerDeps, catalog.prepareBelief ? Date.now() : now);
    const locked = logBeliefs(fresh, decided, catalog.forTime(now));
    if (freezesHere) stampBeliefs(fresh, locked);
    const [offer] = offers;
    if (!offer) {
      const first = beliefs.map((belief) => decided.get(belief.id)).find((decision) => decision !== undefined);
      return reply(noOfferLine(first?.kind === "none" ? first.reason : "no_market"));
    }
    const card = cardOf(offer.text);
    if (card === undefined) return reply(lines.noMarket);
    postOffer(groupId, target, offer, card, true);
  }

  /**
   * Neutral factual lookup ("@focal why is nvda dumping?", "@focal nvda price"): every price and odd comes from
   * `catalog`; an optional neutral catalyst search adds one factual sentence. Never gives opinions or creates a card.
   */
  async function lookupNow(event: InboundMessage, query: LookupQuery): Promise<string[]> {
    const { groupId, topicId } = event;
    const now = Date.now();
    const current = catalog.forTime(now);
    if (query.kind === "catalog") {
      const summary = formatCatalogSummary(current, now);
      post(groupId, [[summary, { replyTo: event.messageId, topicId }]]);
      return [summary];
    }
    const snapshot = snapshotForSubject(query.subject, current, now);
    let catalyst: string | null = null;
    if ((query.kind === "catalyst" || query.kind === "research") && lookupCatalyst) {
      try {
        const maxChars = query.kind === "research" ? 280 : undefined;
        catalyst = sanitizeCatalyst(await lookupCatalyst(query, now), maxChars);
      } catch {
        logger.warn("catalyst lookup failed", { groupId: redactGroupId(groupId), subject: query.subject });
      }
    }
    if (pacing.stopped) return [];
    const replyLines = formatLookupReply(query, snapshot, catalyst);
    post(groupId, replyLines.map((text, index) => [text, index === 0 ? { replyTo: event.messageId, topicId } : { topicId }] as const));
    return replyLines;
  }

  /** Words that walk a take back. "still bullish on msft" or "i'm not kidding" never do. */
  const retraction = /\b(?:jk|j\/k|kidding|joking|trolling|never\s*mind|nvm|take\s+that\s+(?:back|off)|scratch\s+that|cancel\s+that|retract|sarcasm|not\s+serious|just\s+playing|lol\s+no)\b/i;
  const negatedRetraction = /\b(?:not|no|never|ain't|isn't|aren't|wasn't|weren't|don't|didn't)\s+(?:\w+\s+){0,2}(?:jk|j\/k|kidding|joking|trolling|sarcasm|playing)\b/i;
  const isRetraction = (text: string) => retraction.test(text) && !negatedRetraction.test(text);

  /**
   * An uncalled card whose take its author walked back is withdrawn, so it can't be called, and its
   * logged belief forgotten, so it's never roasted. Only the take's author walks it back, with words
   * that say so (retraction), in this window after the take:
   *   - replying to their own card ("nvm, take that off" under it): that card, whatever the reader
   *     made of the take
   *   - unthreaded, when this read found no take in the take's message ("eth to 15k", then "lmao jk
   *     i'm trolling"): every such card of theirs
   *   - unthreaded after their card was offered, when the reader still returns the take from its
   *     earlier message: their newest card before the walk-back, unless they said a take of their own
   *     at or after it (a reaffirmation)
   * A take that just aged out of the window, one its author only chatted after, or anyone else's
   * "nvm" keeps its card. A called card is never withdrawn (withdrawOffer only takes back open ones).
   */
  function withdrawRetracted(
    groupId: string, messages: readonly { messageId: string; memberId: string; text: string; at: number; replyTo?: string }[],
    beliefs: readonly Belief[],
  ): void {
    const walkBacks = messages.flatMap((message, index) => (isRetraction(message.text) ? [{ message, index }] : []));
    if (!walkBacks.length) return;
    const offers = new Map(storage.offersForGroup(groupId).map((offer) => [offer.id, offer]));
    const withdraw = (offerId: string, beliefId: string) => {
      if (!storage.withdrawOffer(offerId)) return;
      // A frozen call keeps its grade: its retraction can withdraw the card, never the lock or verdict.
      let frozenCall = false;
      try {
        frozenCall = frozen !== undefined && (frozen.forecast(beliefId) !== undefined || frozen.verdict(beliefId) !== undefined);
      } catch {
        frozenCall = false;
      }
      if (!frozenCall) social?.removeSnapshot(beliefId);
      logger.info("card withdrawn: take walked back", { offerId });
    };

    for (const { message } of walkBacks) {
      const card = message.replyTo === undefined ? undefined : storage.card(groupId, message.replyTo);
      const offer = card && offers.get(card.offerId);
      if (offer && offer.memberId === message.memberId) withdraw(offer.id, offer.beliefId);
    }

    const order = new Map(messages.map((message, index) => [message.messageId, index]));
    const read = new Set(beliefs.map((belief) => belief.messageIds[0]));
    const open = storage.openCardsForTakes(groupId, [...order.keys()]);
    for (const take of open) {
      const at = order.get(take.messageId)!;
      const mine = walkBacks.filter(({ message, index }) => index > at && message.memberId === take.memberId);
      if (!read.has(take.messageId)) {
        if (mine.length) withdraw(take.offerId, take.beliefId);
        continue;
      }
      const offeredAt = offers.get(take.offerId)?.offeredAt;
      const walkBack = mine.find(({ message }) => offeredAt !== undefined && message.at > offeredAt);
      if (!walkBack) continue;
      const newest = open.filter((other) => other.memberId === take.memberId && order.get(other.messageId)! < walkBack.index)
        .reduce((last, other) => (order.get(other.messageId)! > order.get(last.messageId)! ? other : last));
      if (newest.offerId !== take.offerId) continue;
      const reaffirmed = beliefs.some((belief) => belief.memberId === take.memberId
        && (order.get(belief.messageIds[0] ?? "") ?? -1) >= walkBack.index);
      if (!reaffirmed) withdraw(take.offerId, take.beliefId);
    }
  }

  /**
   * Logs each new belief for the social game, once: a price belief with its ticker and the mark now,
   * an event belief with the market its card was on (none when it got no card, so it's never scored).
   * A price belief whose card is only event legs ("btc dips to $58k") is logged as that bet, so only
   * its market's result scores it, never a spot move.
   */
  function logBeliefs(
    beliefs: readonly Belief[], decided: ReadonlyMap<string, OfferDecision>, at: ReturnType<CatalogProvider["forTime"]>,
  ): Map<string, FrozenForecast> {
    const locked = new Map<string, FrozenForecast>();
    if (!social) return locked;
    const now = Date.now();
    for (const belief of beliefs) {
      const decision = decided.get(belief.id);
      const basket = decision?.kind === "offer" ? decision.basket : undefined;
      const instrument = belief.kind === "price" ? basket?.instrument ?? resolveInstrument(belief, at.instruments) : undefined;
      const mark = instrument ? at.perps.find((market) => market.symbol === instrument.symbol)?.mark ?? null : null;
      const event = basket?.legs.find((leg): leg is EventLeg => leg.kind === "event");
      const subject = basket && event && basket.legs.every((leg) => leg.kind === "event") ? basketSubject(basket) : undefined;
      const bet = subject && "bet" in subject ? subject.bet : undefined;
      let recorded = false;
      try {
        if (belief.kind === "price" && event && bet !== undefined) {
          recorded = social.recordSnapshot({
            beliefId: belief.id, groupId: belief.groupId, memberId: belief.memberId, kind: "event", quote: belief.quote,
            symbol: null, direction: null, claim: bet, stance: event.outcome, marketId: event.marketId, entryMarkMicros: null,
            horizon: belief.horizon, at: belief.at, deadlineAt: horizonDeadline(belief.at, belief.horizon), called: false,
          });
        } else {
          recorded = social.recordSnapshot({
            beliefId: belief.id, groupId: belief.groupId, memberId: belief.memberId, kind: belief.kind, quote: belief.quote,
            symbol: instrument?.symbol ?? null, direction: belief.kind === "price" ? belief.direction : null,
            claim: belief.kind === "event" ? belief.claim : null,
            // The side its card took on the market (a claim can be the market's NO), so its market's result scores it.
            stance: belief.kind === "event" ? event?.outcome ?? belief.stance : null,
            marketId: belief.kind === "event" ? event?.marketId ?? null : null,
            entryMarkMicros: mark !== null && mark > 0n ? mark : null, horizon: belief.horizon, at: belief.at,
            deadlineAt: horizonDeadline(belief.at, belief.horizon), called: false,
          });
        }
      } catch {
        logger.warn("belief log failed", { beliefId: belief.id });
      }
      if (!recorded) continue;
      const frozenCall = freeze(belief, basket, now);
      if (frozenCall) locked.set(belief.id, frozenCall);
    }
    return locked;
  }

  /**
   * What sends a member who needs a wallet to setup: the group's lines, the first in reply to `replyTo`, with any
   * private send already made. Binding a chat identity to a member's wallet takes proof that the member controls it,
   * so a one-time token is only ever delivered privately:
   *   - an iMessage phone is its own member (Privy's SMS sign-in proves it): the setup line, then the
   *     plain link on its own so the app shows its preview
   *   - a Telegram user: the setup line, then a deep link that opens a private chat with the bot, where
   *     only that user's /start gets the tokened web link (start)
   *   - an iMessage email: the tokened link in a 1:1 iMessage to that handle; the group hears "sent you
   *     the link." One that has never texted focal's line can't be sent to: the group hears "text me
   *     first." instead, and the private send is never retried.
   * `say` is what the group hears: a call's lines (sendSetup), or the nudge's after a card (nudge).
   */
  async function setupTexts(
    groupId: string, topicId: number | undefined, replyTo: string, handle: string, say: SetupLines,
  ): Promise<(readonly [string, SendOptions])[]> {
    const line = [say.setup, { replyTo, topicId }] as const;
    if (!setupUrl) return [line];
    if (ChatIdentities.isMember(app, handle)) return [line, [setupUrl, { link: true, topicId }]];
    // A DM is the member's own private chat: its tokened link goes right there.
    if (isDmGroup(groupId)) return [line, [`${setupUrl}?t=${identities.issue(app, handle, Date.now(), "web")}`, { link: true }]];
    if (transport.startLink) {
      return [line, [transport.startLink(identities.issue(app, handle, Date.now(), "start")), { link: true, topicId }]];
    }
    if (!transport.direct) return [line];
    try {
      await transport.direct(handle, `${setupUrl}?t=${identities.issue(app, handle, Date.now(), "web")}`);
    } catch (error) {
      if (error instanceof ChatSendError && error.contactFirst) return [[say.textFirst, { replyTo, topicId }]];
      if (!pacing.stopped) logger.warn("private setup link failed", { groupId });
      return [];
    }
    return [[say.sentLink, { replyTo, topicId }]];
  }

  /**
   * Sends a member who needs a wallet to setup (setupTexts), in reply to `replyTo`. `labelled` puts the executor's
   * label on the group line, for a reply about a call.
   */
  async function sendSetup(
    groupId: string, topicId: number | undefined, replyTo: string, handle: string, labelled = false,
  ): Promise<void> {
    const label = (text: string) => (labelled ? callText(text) : text);
    const texts = await setupTexts(groupId, topicId, replyTo, handle,
      { setup: label(lines.setup), sentLink: label(lines.sentLink), textFirst: label(lines.textFirst) });
    if (!texts.length) return;
    await answer(groupId, topicId, texts).catch(() => {
      if (!pacing.stopped) logger.warn("reply failed", { groupId });
    });
  }

  /**
   * Right after a card posts: its take's author, when they aren't set up (activeWallet), is sent to setup by name, in
   * reply to the card, so their call goes through. Only with a setup link to give, and at most once per member per
   * group in nudgeGapMs (claimNudge). Its lines are queued, never awaited, and it never throws.
   */
  async function nudge(
    groupId: string, topicId: number | undefined, cardId: string, author: { memberId: string; memberName: string },
  ): Promise<void> {
    try {
      if (!setupUrl || activeWallet(author.memberId) || !storage.claimNudge(groupId, author.memberId, Date.now())) return;
      // The read already resolved the name (members.names).
      const say = isDmGroup(groupId) ? { setup: dmLines.nudge, sentLink: lines.sentLink, textFirst: lines.textFirst } : nudgeLines(author.memberName);
      const texts = await setupTexts(groupId, topicId, cardId, author.memberId, say);
      if (texts.length) void answer(groupId, topicId, texts).catch(() => {
        if (!pacing.stopped) logger.warn("setup nudge failed", { groupId });
      });
    } catch {
      if (!pacing.stopped) logger.warn("setup nudge failed", { groupId });
    }
  }

  const dmSetupNudgeAt = 3;
  const dmFreeMessageLimit = 3;

  function recordDmFreeUse(handle: string): number {
    if (!setupUrl || activeWallet(handle)) return 0;
    return storage.incrementDmFreeUsed(handle);
  }

  /**
   * After a few DM messages from a member without a wallet (e.g. research questions, quotes, or agent asks before
   * any card), send one calm setup prompt + link. Shares claimNudge so a member is nudged at most once per nudgeGapMs.
   * Skips when the reply already mentioned setup/wallet or was a no-take/no-market dead end.
   */
  async function maybeNudgeDmSetup(event: InboundMessage, replyText?: string): Promise<void> {
    if (!setupUrl || activeWallet(event.handle)) return;
    if (replyText && /\b(?:setup|set up|wallet|\/setup|\/access)\b/i.test(replyText)) return;
    if (storage.dmFreeUsed(event.handle) < dmSetupNudgeAt) return;
    if (!storage.claimNudge(event.groupId, event.handle, Date.now())) return;
    try {
      const texts = await setupTexts(event.groupId, undefined, event.messageId, event.handle, {
        setup: dmLines.chatNudge, sentLink: lines.sentLink, textFirst: lines.textFirst,
      });
      if (texts.length) void answer(event.groupId, undefined, texts).catch(() => {
        if (!pacing.stopped) logger.warn("setup nudge failed", { groupId: redactGroupId(event.groupId) });
      });
    } catch {
      if (!pacing.stopped) logger.warn("setup nudge failed", { groupId: redactGroupId(event.groupId) });
    }
  }

  /** Hard-gates an unfunded DM user once they exhaust their lifetime free preview replies (never reset by 48h sweep). */
  async function enforceDmSetupGate(event: InboundMessage): Promise<boolean> {
    if (!setupUrl || activeWallet(event.handle)) return false;
    if (storage.dmFreeUsed(event.handle) < dmFreeMessageLimit) return false;
    try {
      const texts = await setupTexts(event.groupId, undefined, event.messageId, event.handle, {
        setup: dmLines.setupGate, sentLink: lines.sentLink, textFirst: lines.textFirst,
      });
      if (texts.length) await answer(event.groupId, undefined, texts).catch(() => {
        if (!pacing.stopped) logger.warn("reply failed", { groupId: redactGroupId(event.groupId) });
      });
    } catch {
      if (!pacing.stopped) logger.warn("reply failed", { groupId: redactGroupId(event.groupId) });
    }
    return true;
  }

  /**
   * The wallet focal calls from for a chat identity: its bound member's, with focal's signer active. Undefined means
   * they set up first. A paused wallet is set up.
   */
  function activeWallet(handle: string): MemberWallet | undefined {
    const member = identities.member(app, handle);
    const wallet = member === undefined ? undefined : wallets.member(member);
    return wallet?.signer === "active" ? wallet : undefined;
  }

  /**
   * A Telegram user opened the deep link from sendSetup. Only the user it was issued for gets an
   * answer: the web setup link, privately, with a token tied to them. Anyone else gets nothing.
   */
  async function start(event: InboundStart): Promise<void> {
    if (!setupUrl || !transport.direct) return;
    const token = identities.redeemStart(app, event.token, event.handle, Date.now());
    if (token === undefined) return;
    await transport.direct(event.handle, `${setupUrl}?t=${token}`).catch(() => {
      if (!pacing.stopped) logger.warn("private setup link failed");
    });
  }

  /** One message each, the executor's label on the last, as replies to `replyTo`. */
  function sayer(event: InboundMessage | InboundReaction, replyTo: string) {
    const topicId = event.kind === "message" ? event.topicId : undefined;
    return (...texts: (string | undefined)[]) => {
      const lines = texts.length ? texts : [undefined];
      const labelled = lines.map((text, index) => (index === lines.length - 1 ? callText(text) : text ?? ""));
      const sent = labelled.filter(Boolean).map((text) => [text, { replyTo, topicId }] as const);
      if (sent.length) post(event.groupId, sent);
    };
  }

  /** A call redelivered after a stop is finished under its confirmation; true when the event was seen before. */
  async function resumeSeen(event: InboundMessage | InboundReaction, replyTo: string, say: ReturnType<typeof sayer>): Promise<boolean> {
    const seen = members.seenCall(event.eventId);
    if (!seen) return false;
    // Still running in this process: a redelivery never resumes it alongside.
    if (seen.unfinished && !running.has(event.eventId)) {
      if (seen.unfinished.offerId.startsWith("close:")) await finishFold(event, seen.unfinished, replyTo, say);
      else await execute(event, seen.unfinished, true, replyTo, say);
    }
    return true;
  }

  /**
   * A card a call or fade can't land on, answered when that's owed; true when refused.
   *   - expired, or withdrawn (its take walked back): gone either way, said only to a reply to it
   *   - an unthreaded call's newest card, when a take logged after it got no card, or none posted
   *     before the call was sent (it was delivered late, after that card): the group moved on to that
   *     take, so the call isn't put on the older card ("no card for that one."). The same
   *     when a newer card is still queued, or a message after the card is still unread (its read
   *     failed): settleFirst read it first, so either may be that take.
   * Each refusal is recorded under the event, so a redelivery stays quiet.
   */
  function refuseStale(
    event: InboundMessage | InboundReaction, card: Card, named: boolean, now: number, say: ReturnType<typeof sayer>,
  ): boolean {
    const stale = staleness(event, card, named, now);
    if (!stale) return false;
    if (stale === "gone" && !named && !isDmGroup(event.groupId)) return true;
    members.refuseCall(event.eventId, card.offerId, event.handle, "expired", now);
    say(stale === "gone" ? lines.gone : isDmGroup(event.groupId) ? dmLines.noCard : lines.noCard);
    return true;
  }

  /** Why a call can't land on a card (refuseStale): it's gone, or the group moved on from it. */
  function staleness(
    event: InboundMessage | InboundReaction, card: Card, named: boolean, now: number,
  ): "gone" | "moved" | undefined {
    if (now - card.offeredAt >= config.offerLifetimeMs || storage.offerStatus(card.offerId) === "ignored") return "gone";
    if (named || card.postedAt === undefined) return undefined;
    const moved = cadence.hasPendingSince(event.groupId, card.postedAt) || [...queuedCards.values()].includes(event.groupId)
      || storage.hasBeliefAfter(app, event.groupId, card.postedAt, event);
    return moved ? "moved" : undefined;
  }

  /**
   * An unthreaded call waits for the read of any message sent after its card, run at once: until then,
   * nobody knows whether that message was a newer take (refuseStale).
   */
  async function settleFirst(event: InboundMessage | InboundReaction, card: Card, named: boolean): Promise<void> {
    if (!named && card.postedAt !== undefined) await cadence.settle(event.groupId, card.postedAt);
  }

  /**
   * A call on a card: by reply or 👍 on that card, or with no reply, the newest card posted before the
   * call by the chat's own order. Each event is handled once, and each member gets one basket per card
   * (the card itself, its fade, or one of its legs). Before anything is confirmed: a live card, not
   * already in, a sane amount, a wallet with focal's signer, not paused, an amount (a plain "call" or a
   * 👍 is asked how much, and nothing is reserved), and at least the basket's minimum. A redelivered
   * event is looked up by its claim first, so a call a stop interrupted is finished under its stored
   * confirmation and card even once the card has expired.
   *
   * `keep` ("call perp", "call 20 without event") calls one leg of a two-leg card: the other is
   * dropped and what's left is kept as its own offer, so execution and tracking read it like a card.
   */
  async function takeCall(
    event: InboundMessage | InboundReaction, call: Call, findCard: () => Card | undefined, named: boolean, keep?: "perp" | "event",
  ): Promise<void> {
    const { groupId, eventId } = event;
    const topicId = event.kind === "message" ? event.topicId : undefined;
    // A reaction's message is the card it's on.
    const replyTo = event.messageId;
    const say = sayer(event, replyTo);
    if (await resumeSeen(event, replyTo, say)) return;
    const card = findCard();
    if (!card) return;
    await settleFirst(event, card, named);
    if (members.seenCall(eventId)) return;
    const now = Date.now();
    if (refuseStale(event, card, named, now, say)) return;
    // The member behind this chat identity: their phone handle, which keys their wallet.
    const member = identities.member(app, event.handle);
    const caller = member ?? event.handle;
    const refuse = (outcome: CallOutcome, text: string) => {
      members.refuseCall(eventId, card.offerId, caller, outcome, now);
      say(text);
    };
    const related = storage.relatedOffers(card.offerId);
    if (members.holdsAny(related, caller)) return refuse("already_in", lines.alreadyIn);
    if (call.kind === "too_big") return refuse("too_big", lines.tooBig);
    const offered = storage.basket(card.offerId);
    if (!offered) throw new Error("A posted card has no basket");
    // Keeping one kind drops every leg of the other, on each part of a thesis.
    const basket = keep ? keepOnly(offered, keep) : offered;
    if (!basket) return refuse("failed", noLegLine(keep!));
    const wallet = activeWallet(event.handle);
    if (member === undefined || !wallet) {
      members.refuseCall(eventId, card.offerId, caller, "no_wallet", now);
      return void sendSetup(groupId, topicId, replyTo, event.handle, true);
    }
    if (wallet.paused) return refuse("paused", lines.paused);
    if (call.kind === "plain") return askHowMuch(event, { card, verb: "call", keep }, caller, now, minimumOf(basket));
    const { amountMicros } = call;
    const sized = sizeBasket(basket, amountMicros);
    if (sized.kind === "below_minimum") {
      return refuse("below_minimum", belowMinimumLine(amountMicros, sized.minimumMicros, isDmGroup(groupId) ? "invest" : "call"));
    }

    const offerId = basket === offered ? card.offerId : variantId("leg", randomUUID());
    if (offerId !== card.offerId) storage.reserveVariant(offerId, card, member, basket);
    const claimed = members.claimCall(eventId, offerId, member, now, () =>
      wallets.recordConfirmation({ handle: member, kind: "basket", ref: offerId, amountMicros, eventId, at: now }).id, related);
    if (claimed === "seen") return;
    if (claimed === "already_in") return say(lines.alreadyIn);
    await execute(event, { offerId, handle: member, amountMicros, ...claimed }, false, replyTo, say);
  }

  /**
   * "fade 20": the other side of a card, quoted fresh (fadeBasket), kept as its own offer and called
   * like any card. The same checks as a call ("fade" alone is asked how much), and the same one basket
   * per member per card.
   * The fade is recorded with its confirmation, in the same write, so the board always knows it.
   */
  async function takeFade(
    event: InboundMessage, call: Call, findCard: () => Card | undefined, named: boolean, fresh: boolean,
  ): Promise<void> {
    if (!social) return;
    const { groupId, eventId, topicId } = event;
    const replyTo = event.messageId;
    const say = sayer(event, replyTo);
    if (await resumeSeen(event, replyTo, say)) return;
    const card = findCard();
    // Answered once: a redelivered fade isn't fresh.
    if (!card) return void (fresh && say(lines.noCardToFade));
    await settleFirst(event, card, named);
    if (members.seenCall(eventId)) return;
    const now = Date.now();
    if (refuseStale(event, card, named, now, say)) return;
    const member = identities.member(app, event.handle);
    const caller = member ?? event.handle;
    const refuse = (outcome: CallOutcome, text: string) => {
      members.refuseCall(eventId, card.offerId, caller, outcome, now);
      say(text);
    };
    const related = storage.relatedOffers(card.offerId);
    if (members.holdsAny(related, caller)) return refuse("already_in", lines.alreadyIn);
    if (call.kind === "too_big") return refuse("too_big", lines.tooBig);
    const offered = storage.basket(card.offerId);
    if (!offered) throw new Error("A posted card has no basket");
    const wallet = activeWallet(event.handle);
    if (member === undefined || !wallet) {
      members.refuseCall(eventId, card.offerId, caller, "no_wallet", now);
      return void sendSetup(groupId, topicId, replyTo, event.handle, true);
    }
    if (wallet.paused) return refuse("paused", lines.paused);
    const freshFade = await catalogWithFreshEvents(catalog, offered, now);
    const faded = fadeBasket(offered, freshFade.catalog, freshFade.now);
    if (faded.kind !== "basket") return refuse("failed", lines.cantFade);
    if (call.kind === "plain") return askHowMuch(event, { card, verb: "fade" }, caller, now, minimumOf(faded.basket));
    const { amountMicros } = call;
    const sized = sizeBasket(faded.basket, amountMicros);
    if (sized.kind === "below_minimum") return refuse("below_minimum", belowMinimumLine(amountMicros, sized.minimumMicros));
    // What the fade actually commits, in whole lots: "fade 20" may put $17.94 down.
    const stakeMicros = sized.spentMicros;

    const offerId = variantId("fade", randomUUID());
    storage.reserveVariant(offerId, card, member, faded.basket);
    const claimed = members.claimCall(eventId, offerId, member, now, () => {
      const { id } = wallets.recordConfirmation({ handle: member, kind: "basket", ref: offerId, amountMicros, eventId, at: now });
      social.recordFade({ offerId: card.offerId, groupId, handle: member, confirmationId: id, amountMicros, at: now });
      return id;
    }, related);
    if (claimed === "seen") return;
    if (claimed === "already_in") return say(lines.alreadyIn);
    await execute(event, { offerId, handle: member, amountMicros, ...claimed }, false, replyTo, say, (bought) => {
      // Someone's on the card's own side: it's a rivalry now.
      const callers = members.holders(related.filter((id) => !isFadeOffer(id))).filter((handle) => handle !== member);
      const believer = identities.member(app, offered.belief.memberId) ?? offered.belief.memberId;
      const rival = callers.includes(believer) ? believer : callers[0];
      if (rival === undefined) return undefined;
      const subject = basketSubject(offered);
      const nameOf = members.names(app, groupId);
      return formatRivalryAnnouncement(
        nameOf(rival), nameOf(member),
        "ticker" in subject ? subject.ticker : subject.bet, bought ? boughtSpend(bought) : stakeMicros,
      );
    });
  }

  /** Posts a rivalry announcement. */
  function announceRivalry(groupId: string, text: string, options: SendOptions): void {
    post(groupId, [[text, options]]);
  }

  /**
   * "how much? say call 20. min $10.": a call or fade with no amount buys nothing. The line is kept under its posted
   * message, so a bare amount in reply to it is the call it asked about. A line whose message isn't known (its send
   * was ambiguous) is never kept: a reply to it is a loose amount.
   */
  function askHowMuch(event: InboundMessage | InboundReaction, ask: Ask, caller: string, now: number, minimumMicros: bigint): void {
    const { groupId, eventId, messageId } = event;
    const topicId = event.kind === "message" ? event.topicId : undefined;
    members.refuseCall(eventId, ask.card.offerId, caller, "no_amount", now);
    const line = callText(howMuchLine(isDmGroup(groupId) ? "invest" : ask.verb, minimumMicros, ask.keep));
    void answer(groupId, topicId, [[line, { replyTo: messageId, topicId }]])
      .then((posted) => storage.recordAsk(groupId, posted, ask, Date.now()))
      .catch(() => {
        if (!pacing.stopped) logger.warn("reply failed", { groupId });
      });
  }

  /** The card a loose amount may be about: the one an unthreaded call would be on, posted at most hintWindowMs before it. */
  function hintCard(groupId: string, message: { messageId: string; at: number }): Card | undefined {
    const card = storage.newestCard(app, groupId, message);
    if (!card || card.postedAt === undefined || storage.offerStatus(card.offerId) === "ignored") return undefined;
    return message.at - card.postedAt <= botConfig.call.hintWindowMs ? card : undefined;
  }

  /**
   * A line the group's tab takes, or null for chat. "said to focal" counts a Telegram mention (`mentioned`). Without a
   * tab, every tab line is still kept out of the reader. With one, a line not said to focal whose names aren't in the
   * group ("pay lee") stays chat.
   */
  function tabLine(groupId: string, handle: string, text: string, replyTo: string | undefined, mentioned: boolean): ParsedTab | null {
    // "not me" or "got it" is a tab line only as a reply.
    const parsed = parseTabCommand(text, { hasReply: replyTo !== undefined });
    if (!parsed) return null;
    const tab = { ...parsed, addressed: parsed.addressed || mentioned };
    return !tabFlow || tabFlow.claims(groupId, handle, tab, replyTo) ? tab : null;
  }

  /** What's stored for a tab line: as said to focal, with "focal, " for a Telegram mention its words no longer show. */
  const tabText = (said: string, replyTo: string | undefined, mentioned: boolean) =>
    mentioned && !parseTabCommand(said, { hasReply: replyTo !== undefined })?.addressed ? `focal, ${said.trim()}` : said;

  /**
   * Whether a member's typed message stays out of the reader: a command, a tab line the tab takes (tabLine), or a bare
   * amount that may be about a card (a reply to the card or to its how-much line, or one hintCard finds). Read from
   * what's stored, so a restart agrees.
   */
  function isTypedCommand(
    groupId: string, message: { messageId: string; memberId: string; text: string; at: number; replyTo?: string },
  ): boolean {
    if (isCommand(message.text) || tabLine(groupId, message.memberId, message.text, message.replyTo, false)) return true;
    if (!parseAmount(commandText(message.text))) return false;
    const { replyTo } = message;
    return (replyTo !== undefined && Boolean(storage.card(groupId, replyTo) ?? storage.ask(groupId, replyTo)))
      || hintCard(groupId, message) !== undefined;
  }

  /**
   * A bare amount ("200", "$7.50", "200$"). In reply to a card it's "call 200" on that card, by whoever sent it; in reply
   * to focal's "how much?" line it's the call that line asked about. Loose (or in reply to another of focal's lines)
   * within hintWindowMs of the card an unthreaded call would be on, it gets "say call 200 to back it." and buys nothing.
   * In reply to anyone else's message it's chat.
   */
  async function bareAmount(event: InboundMessage, amount: Call, fresh: boolean): Promise<void> {
    const { groupId, replyTo } = event;
    if (replyTo !== undefined) {
      const card = storage.card(groupId, replyTo);
      if (card) return takeCall(event, amount, () => card, true);
      const asked = storage.ask(groupId, replyTo);
      if (asked?.verb === "fade") return takeFade(event, amount, () => asked.card, true, fresh);
      if (asked) return takeCall(event, amount, () => asked.card, true, asked.keep);
      if (!event.directed) return;
    }
    // Over the typo guard there's nothing to suggest.
    if (!fresh || amount.kind !== "amount") return;
    const card = hintCard(groupId, event);
    if (!card) return;
    await settleFirst(event, card, false);
    if (staleness(event, card, false, Date.now())) return;
    // Already in: the amount is about something else.
    if (members.holdsAny(storage.relatedOffers(card.offerId), identities.member(app, event.handle) ?? event.handle)) return;
    sayer(event, event.messageId)(hintLine(amount.amountMicros));
  }

  /**
   * Carries out a confirmed call and answers it: after the 👀, what it bought (boughtLine), or the executor's own
   * lines. `resumed` when finishing one a crash interrupted. `rivalry`: a fade's announcement, given what it bought;
   * with a bought line it's one message, the bought line then the announcement, so the amount isn't said twice.
   */
  async function execute(
    event: InboundMessage | InboundReaction, { offerId, handle, amountMicros, confirmationId }: UnfinishedCall,
    resumed: boolean, replyTo: string, say: (...texts: (string | undefined)[]) => void,
    rivalry?: (bought: Bought | undefined) => string | undefined,
  ): Promise<void> {
    const { eventId } = event;
    const topicId = event.kind === "message" ? event.topicId : undefined;
    running.add(eventId);
    const outcome = await executor.callBasket({
      groupId: event.groupId, offerId, handle, amountMicros, confirmationId, resumed,
    }).catch((): ExecutorOutcome => ({ kind: "ambiguous" })).finally(() => running.delete(eventId));
    members.finishCall(eventId, outcome.kind);
    if (outcome.kind === "done" || outcome.kind === "ambiguous") {
      storage.markCalled(offerId);
      // One leg of a card is a call on the card; a fade isn't.
      const card = isVariant(offerId) && !isFadeOffer(offerId) ? parentOffer(storage.db, offerId) : undefined;
      if (card) storage.markCalled(card);
      const basket = isFadeOffer(offerId) ? undefined : storage.basket(offerId);
      // The belief's own author put money on it: off the all talk board.
      if (basket && social && (identities.member(app, basket.belief.memberId) ?? basket.belief.memberId) === handle) {
        social.markBeliefCalled(basket.belief.id);
      }
    }
    // A live executor's own lines (the gas swap, a partial basket's legs) replace the usual one.
    const said = outcome.lines?.length ? outcome.lines : undefined;
    if (outcome.kind === "done") {
      await transport.react(event.groupId, replyTo, "👀").catch(() => {});
      const bought = outcome.bought && boughtLine(outcome.bought, amountMicros);
      const announcement = rivalry?.(outcome.bought);
      if (bought && announcement) {
        return announceRivalry(event.groupId, callText(`${bought}\n${announcement}`), { replyTo, topicId });
      }
      say(...bought ? [bought] : said ?? []);
      if (announcement) announceRivalry(event.groupId, announcement, { topicId });
      return;
    }
    if (outcome.kind === "insufficient_funds") {
      const topUp = fundUrl(setupUrl, amountMicros);
      const linesOut = (said ?? [outcomeLine(outcome, amountMicros)]).filter((text): text is string => Boolean(text));
      if (topUp && linesOut.length) {
        const labelled = linesOut.map((text, index) => (index === linesOut.length - 1 ? callText(text) : text));
        post(event.groupId, [
          ...labelled.map((text): readonly [string, SendOptions] => [text, { replyTo, topicId }]),
          [topUp, { link: true, topicId }],
        ]);
        return;
      }
    }
    say(...said ?? [outcomeLine(outcome, amountMicros)]);
  }

  /**
   * "fold", "fold nvda": closes one of the member's open baskets in this group, the one on the card
   * replied to, else the one on the named ticker, else their newest. The close is confirmed like a
   * call (a close confirmation, ref close:<opening confirmation>) and claimed once per chat event.
   */
  async function fold(event: InboundMessage, symbol: string | undefined): Promise<void> {
    if (!executor.closeBasket) return;
    const { groupId, eventId } = event;
    const replyTo = event.messageId;
    const say = sayer(event, replyTo);
    if (await resumeSeen(event, replyTo, say)) return;
    const now = Date.now();
    const member = identities.member(app, event.handle) ?? event.handle;
    const open = readOpenPositions({ db: storage.db, members, catalog: catalog.forTime(now), now, execution }, groupId)
      // A settled basket (every leg resolved) has nothing left to fold: it's closed at its payout.
      .filter((position) => position.handle === member && !position.settled);
    const card = event.replyTo === undefined ? undefined
      : storage.card(groupId, event.replyTo) ?? storage.cardForReply(app, groupId, event.replyTo, event);
    const onCard = card && new Set(storage.relatedOffers(card.offerId));
    const ticker = symbol?.toLowerCase();
    const matching = onCard ? open.filter((position) => onCard.has(position.offerId))
      : ticker ? open.filter((position) => position.subject === ticker
        || position.legs.some((leg) => (leg.kind === "perp" || leg.kind === "spot") && saysTicker(leg.symbol, ticker)))
        : open;
    const holding = matching.at(-1);
    if (!holding) {
      members.refuseCall(eventId, "close:", member, "failed", now);
      return say(lines.nothingToFold);
    }
    const ref = closeRef(holding.confirmationId);
    const claimed = members.claimCall(eventId, ref, member, now, () =>
      wallets.recordConfirmation({ handle: member, kind: "basket", ref, amountMicros: 1n, eventId, at: now }).id, []);
    if (claimed === "seen") return;
    if (claimed === "already_in") return say(lines.nothingToFold);
    await finishFold(event, { offerId: ref, handle: member, amountMicros: 1n, ...claimed }, replyTo, say);
  }

  /** Carries out a claimed fold and answers it; after a stop, the executor reports what it already did. */
  async function finishFold(
    event: InboundMessage | InboundReaction, { offerId: ref, handle, confirmationId }: UnfinishedCall, replyTo: string,
    say: ReturnType<typeof sayer>,
  ): Promise<void> {
    const { eventId, groupId } = event;
    const openConfirmationId = Number(ref.slice("close:".length));
    const opened = storage.db.prepare("SELECT ref FROM money_confirmations WHERE id = ? AND handle = ? AND kind = 'basket'")
      .get(openConfirmationId, handle);
    const offerId = opened ? String(opened.ref) : undefined;
    const basket = offerId === undefined ? undefined : storage.basket(offerId);
    if (!executor.closeBasket || offerId === undefined || !basket) {
      members.finishCall(eventId, "failed");
      return say(lines.nothingToFold);
    }
    const now = Date.now();
    const at = catalog.forTime(now);
    const markPrices = new Map(at.perps.flatMap((market) => (market.mark !== null && market.mark > 0n ? [[market.symbol, market.mark] as const] : [])));
    const resolved = knownResolutions(storage.db);
    const eventPrices = new Map<string, { bidMicros: bigint; resolved?: "yes" | "no" }>();
    for (const leg of basket.legs) {
      if (leg.kind !== "event") continue;
      const result = resolved.get(leg.marketId);
      const market = at.events.find((candidate) => candidate.marketId === leg.marketId);
      const bid = market ? (leg.outcome === "yes" ? market.sellYesPriceUsd : market.sellNoPriceUsd) : null;
      if (result) eventPrices.set(leg.marketId, { bidMicros: 0n, resolved: result });
      else if (bid !== null && bid > 0n) eventPrices.set(leg.marketId, { bidMicros: bid });
    }
    running.add(eventId);
    const outcome = await executor.closeBasket({
      groupId, offerId, confirmationId, openConfirmationId, handle, markPrices, eventPrices, spotPrices: spotPricesOf(at),
    }).catch((): CloseOutcome => ({ kind: "ambiguous" })).finally(() => running.delete(eventId));
    members.finishCall(eventId, outcome.kind === "nothing_open" ? "failed" : outcome.kind);
    const said = outcome.lines ?? [];
    if (outcome.kind === "done") {
      storage.clearOfferKeys(offerId);
      await transport.react(groupId, replyTo, "👀").catch(() => {});
      const subject = basketSubject(basket);
      return say(foldLine("ticker" in subject ? subject.ticker : undefined, outcome.realizedPnlMicros ?? 0n), ...said);
    }
    if (outcome.kind === "nothing_open") return say(lines.nothingToFold);
    say(...said, outcome.kind === "failed" ? lines.foldFailed : lines.foldUnsure);
  }

  /** "bags", "board", "all talk", …: answered from the group's state, every number from code. */
  function answerCommand(event: InboundMessage, command: SocialCommand): void {
    const { groupId, topicId } = event;
    const now = Date.now();
    if (command === "dashboard") {
      const text = publicUrl ? `${lines.dashboard}\n${publicUrl}/dashboard` : lines.noDashboard;
      return post(groupId, [[text, { replyTo: event.messageId, topicId }]]);
    }
    const state = readGroupState({
      db: storage.db, groupId, members, catalog: catalog.forTime(now), now, execution, social, receipts, identities,
    });
    const nameOf = members.names(app, groupId);
    // Telegram's receipts board, and the demo's simulated one, read the same graded calls everywhere.
    const receiptsBoard = freezesHere && frozen !== undefined;
    const verdicts = receiptsBoard ? frozen.verdictsForGroup(groupId) : [];
    const standings = state.standings;
    const boardUrl = publicUrl ? boardLink(publicUrl, groupId) : undefined;
    let text: string;
    switch (command) {
      case "bags": {
        const member = identities.member(app, event.handle) ?? event.handle;
        const mine = state.trades.filter((trade) => trade.handle === member);
        text = callText(formatPortfolio(nameOf(event.handle),
          mine.filter((trade) => !trade.closed), mine.filter((trade) => trade.closed)));
        break;
      }
      case "board":
        text = receiptsBoard
          ? formatStandingsBoard(standings, { boardUrl })
          : [formatLeaderboard(state.leaderboard), ...publicUrl ? [boardLink(publicUrl, groupId)] : []].join("\n");
        break;
      case "all_talk": text = formatAllTalk(state.allTalk); break;
      case "rivalries": text = formatRivalries(state.rivalries); break;
      case "recap":
        text = receiptsBoard
          ? formatStandingsRecap(standings, { boardUrl, loss: oneStoredLoss(verdicts, nameOf) })
          : state.recap.text;
        break;
      case "receipts": text = receiptsLine(state.receipts, nameOf, publicUrl); break;
    }
    post(groupId, [[text, { replyTo: event.messageId, topicId }]]);
  }

  async function message(event: InboundMessage): Promise<void> {
    const { groupId, handle, replyTo } = event;
    const now = Date.now();
    // Only the member's own typed words are commands; a forward or a photo caption is chatter.
    // "focal board" and "@focal bags" are the command after focal's name.
    const words = event.original ? commandText(event.directed ? event.directedText : event.text) : "";
    const call = parseCall(words);
    const callOption = call ? undefined : parseCallOption(words);
    const fade = social ? parseFade(words) : undefined;
    const folding = executor.closeBasket ? parseFold(words) : undefined;
    const command = parseSocialCommand(words);
    const callMe = parseCallMe(words);
    // "focal that" or "@focal …" (Telegram takes its own @mention out of directedText, so what's left was said to focal).
    const said = event.directed ? event.directedText : event.text;
    const mentioned = event.directed && said !== event.text;
    // The group's tab, after the card and board words and before any lookup, trigger or read: a bill is never a take.
    const tab = tabFlow && event.original && !call && !callOption && !fade && !folding && !command && !callMe
      ? tabLine(groupId, handle, said, replyTo, mentioned) : null;
    const amount = tab ? undefined : parseAmount(words);
    const trigger = !event.original || call || callOption || fade || folding || command || callMe || amount || tab ? undefined
      : parseTrigger(said) ?? (mentioned ? { take: said.trim() } : undefined);
    const stockTarget = trigger?.take || event.directedText;
    const isStock = event.directed && stockLine(stockTarget) !== undefined;
    // Neutral factual lookups ("@focal why is nvda dumping?", "@focal nvda price") run only when focal is directly
    // addressed, never on explicit pricing triggers ("focal that") and never ahead of deadpan opinion refusals.
    const lookup = !event.original || !event.directed || isExplicitPriceTrigger(said) || isStock
      || call || callOption || fade || folding || command || callMe || amount || tab
      ? undefined
      : parseLookup(trigger ? trigger.take : words);
    const recent = event.at >= now - botConfig.read.windowMs;
    // A command is never a belief: "board" and "fade 20" stay out of the reader, and so does an amount on a card. A
    // trigger or directed lookup is handled on its own, now.
    const forReader = recent && !call && !callOption && !fade && !folding && !command && !callMe && !trigger && !lookup
      && !tab && !(amount && isTypedCommand(groupId, { ...event, memberId: handle, text: words }));
    // A tab line is kept as it was said to focal (tabText), so reading it back from storage still finds it a tab line.
    const fresh = event.text !== "" && event.at >= now - botConfig.retentionMs && storage.addMessage(groupId, {
      messageId: event.messageId, memberId: handle, memberName: event.fallbackName, text: tab ? tabText(said, replyTo, mentioned) : event.text,
      at: event.at,
      replyTo: event.replyTo, topicId: event.topicId, original: event.original,
    }, forReader ? app : undefined);
    if (fresh && forReader) cadence.message(groupId);
    if (fresh) tabFlow?.heard(groupId, handle, event.at);

    if (callMe) {
      members.setName(app, handle, callMe, now);
      if (fresh) await transport.react(groupId, event.messageId, "👍").catch(() => {});
      return;
    }
    // A reply to focal's "how much?" line is on the card it asked about.
    const findCard = () => replyTo === undefined
      ? storage.newestCard(app, groupId, event)
      : storage.cardForReply(app, groupId, replyTo, event) ?? storage.ask(groupId, replyTo)?.card;
    if (call) return takeCall(event, call, findCard, replyTo !== undefined);
    if (callOption) return takeCall(event, callOption.call, findCard, replyTo !== undefined, callOption.keep);
    if (fade) return takeFade(event, fade, findCard, replyTo !== undefined, fresh && recent);
    if (folding) return fold(event, folding.symbol);
    if (command) {
      if (fresh && recent) answerCommand(event, command);
      return;
    }
    if (tab && tabFlow) {
      if (fresh && recent) await tabFlow.message(event, tab);
      return;
    }
    if (amount) return bareAmount(event, amount, fresh && recent);
    if (lookup) {
      if (fresh && recent) {
        if ((lookup.kind === "catalyst" || lookup.kind === "research") && !checkGroupRateLimit(groupId, handle, now)) {
          post(groupId, [["slow down a sec — try again in a minute.", { replyTo: event.messageId, topicId: event.topicId }]]);
          return;
        }
        await lookupNow(event, lookup);
      }
      return;
    }
    // Agent/alert commands in a group chat are never directional takes: point the member to their DM.
    const groupAgentText = trigger ? trigger.take : words;
    if (agents && event.directed && !isExplicitPriceTrigger(said) && groupAgentText && parseAgentCommand(groupAgentText)) {
      if (fresh && recent) post(groupId, [["set alerts in a dm with me.", { replyTo: event.messageId, topicId: event.topicId }]]);
      return;
    }
    // "@focal are you a bot" or "@focal is nvda bullish or bearish?" is a stock line, never a take.
    if (trigger && !(trigger.take && stockLine(trigger.take) !== undefined)) {
      if (fresh && recent) {
        // Bare @focal mentions without an explicit price trigger shouldn't respond with "i don't see a take in that."
        if (!isExplicitPriceTrigger(said)) {
          const clean = trigger.take.trim().toLowerCase().replace(/[?!.]+$/, "");
          if (clean === "help" || clean === "commands") {
            post(groupId, [["say focal that on a take, or @focal <ticker> price. dm me for your own portfolio.", { replyTo: event.messageId, topicId: event.topicId }]]);
            return;
          }
          if (clean === "setup" || clean === "set up") {
            await sendSetup(groupId, event.topicId, event.messageId, handle);
            return;
          }
          if (!clean) return;
        }
        if (!checkGroupRateLimit(groupId, handle, now)) {
          post(groupId, [["slow down a sec — try again in a minute.", { replyTo: event.messageId, topicId: event.topicId }]]);
          return;
        }
        await priceNow(event, trigger.take);
      }
      return;
    }

    if (!fresh || !recent || !event.directed || pendingStock.has(groupId)) return;
    const line = stockLine(event.directedText);
    if (line === undefined) return;
    pendingStock.add(groupId);
    void pacing.enqueue(groupId, event.topicId, [send(groupId, line, { replyTo: event.messageId, topicId: event.topicId })], () => {
      if (!pacing.stopped) logger.warn("stock reply failed", { groupId, messageId: event.messageId });
    }).finally(() => pendingStock.delete(groupId));
  }

  async function reaction(event: InboundReaction): Promise<void> {
    if (!event.added || !isThumbsUp(event.emoji)) return;
    // A 👍 on a tab line focal is waiting on: a payer's split readback, or a payment claim.
    if (tabFlow && await tabFlow.reaction(event)) return;
    await takeCall(event, { kind: "plain" }, () => storage.card(event.groupId, event.messageId), true);
  }

  // ── A member's 1:1 chat with focal ─────────────────────────────────────────────────────────────────────────────────

  /**
   * A DM message, all of it said to focal and answered at once. In order: "call me sam"; a call on the DM's card
   * ("invest 50", "buy", "call 20 perp", "drop event", or a bare "50"), through takeCall like any group's; "fold";
   * the DM's own words (dmAnswer); a lookup or a stock line; and anything else is a take, priced now (dmPrice). Only the
   * member's own typed words are any of these; the rest is kept and never answered.
   */
  async function dmMessage(event: InboundMessage): Promise<void> {
    const { groupId, handle, replyTo } = event;
    const now = Date.now();
    const words = event.original ? commandText(event.text) : "";
    const callMe = parseCallMe(words);
    const invest = callMe ? undefined : parseInvest(words);
    const callOption = callMe || invest ? undefined : parseCallOption(words);
    const amount = callMe || invest || callOption ? undefined : parseAmount(words);
    const folding = executor.closeBasket ? parseFold(words) : undefined;
    // A fade or a tab line ("split 84 with sam", "pay maya") is a group's. A raw pasted address is explicitly refused.
    const dmTab = parseTabCommand(words);
    const command = parseDmCommand(words)
      ?? (dmTab?.command.kind === "raw_address_refusal" ? undefined : (parseFade(words) || dmTab ? "group_only" : undefined));
    const recent = event.at >= now - botConfig.read.windowMs;
    // Kept like a group's messages (a take's source, a reply's parent). Its read record names the DM's app, which is
    // how its positions are found (holdings, the dashboard), but the cadence never reads a DM, restart included.
    const fresh = event.text !== "" && event.at >= now - botConfig.retentionMs && storage.addMessage(groupId, {
      messageId: event.messageId, memberId: handle, memberName: event.fallbackName, text: event.text, at: event.at,
      replyTo, original: event.original,
    }, app);
    const live = fresh && recent;
    const reply = (text: string) => post(groupId, [[text, { replyTo: event.messageId }]]);

    if (callMe) {
      members.setName(app, handle, callMe, now);
      if (fresh) await transport.react(groupId, event.messageId, "👍").catch(() => {});
      return;
    }
    const call = invest ?? callOption?.call ?? amount;
    if (call) {
      // Never route a reply to a proactive alert or unrelated message onto an old card (CHARACTER.md §9).
      if (replyTo !== undefined && alertMessageIds.has(replyTo)) {
        if (live) {
          const dashboard = publicUrl ? `${publicUrl}/dashboard` : undefined;
          post(groupId, dashboard
            ? [["confirm it on your dashboard.", { replyTo: event.messageId }], [dashboard, { link: true }]]
            : [["confirm it on your dashboard.", { replyTo: event.messageId }]]);
        }
        return;
      }
      // A reply to a card (or to its take, or its "how much?" line) is on that card; unthreaded calls land on the DM's newest.
      const asked = replyTo === undefined ? undefined : storage.ask(groupId, replyTo);
      const named = replyTo === undefined ? undefined : storage.cardForReply(app, groupId, replyTo, event) ?? asked?.card;
      if (replyTo !== undefined && !named) {
        if (live && !members.seenCall(event.eventId)) reply(dmLines.noCard);
        return;
      }
      const card = named ?? storage.newestCard(app, groupId, event);
      if (!card) {
        // A redelivered call was answered the first time.
        if (live && !members.seenCall(event.eventId)) reply(dmLines.noCardYet);
        return;
      }
      return takeCall(event, call, () => card, named !== undefined, callOption?.keep ?? asked?.keep);
    }
    if (folding) return fold(event, folding.symbol);
    const leverage = parseLeverage(words);
    if (leverage !== undefined && live) {
      const card = storage.newestCard(app, groupId, event);
      const existing = card && storage.basket(card.offerId);
      if (!card || !existing || !existing.legs.some((leg) => leg.kind === "perp")) {
        reply("no open perp card to set leverage on.");
        return;
      }
      const current = catalog.forTime(now);
      let applied = leverage;
      const nextLegs = existing.legs.map((leg) => {
        if (leg.kind !== "perp") return leg;
        const market = current.perps.find((m) => m.symbol === leg.symbol && isEligiblePerp(m));
        if (!market || !isEligiblePerp(market)) return leg;
        const capped = Math.min(leverage, marketMaxLeverage(market));
        applied = capped;
        return quotePerp(market, leg.side === "long" ? "up" : "down", capped) ?? leg;
      });
      const updated: Basket = { ...existing, legs: nextLegs };
      if (!storage.updateBasket(card.offerId, updated)) {
        reply("that card's already filled — share a new take to adjust leverage.");
        return;
      }
      const amountMicros = previewAmount(minimumOf(updated));
      const lines = formatDmSingleCard(updated, amountMicros, current);
      const kinds = new Set(updated.legs.map((leg) => leg.kind));
      const updatedCard = dmCard(
        {
          chatLines: [],
          card: {
            lines,
            amountMicros,
            ...(kinds.has("perp") && kinds.has("event") && !kinds.has("spot") ? { drop: "event" as const } : {}),
          },
        },
        labels,
        transport.cardFormat === "html",
      );
      if (updatedCard) {
        rememberDmCard(groupId, lines.join("\n"));
        rememberDmTurn(groupId, "user", words);
        rememberDmTurn(groupId, "assistant", lines.join("\n"));
        post(groupId, [[updatedCard, { replyTo: event.messageId }]]);
      } else {
        reply(`set to ${applied}x. say invest ${amountMicros / 1_000_000n}.`);
      }
      return;
    }
    if (!live || !event.original) return;
    if (dmTab?.command.kind === "raw_address_refusal") return reply(tabLines.rawAddress);
    if (command) return dmAnswer(event, command);
    if (await enforceDmSetupGate(event)) return;
    const boundedWords = words.slice(0, maxLlmInputChars);
    const agentCommand = agents ? parseAgentCommand(boundedWords) : undefined;
    if (agents && agentCommand) {
      if (agentCommand.kind === "create" && setupUrl && !activeWallet(handle)) {
        await sendSetup(groupId, undefined, event.messageId, handle);
        return;
      }
      const member = identities.member(app, handle) ?? handle;
      try {
        const agentReply = agentChatReply(agents, member, agentCommand, catalog.forTime(now), now);
        reply(agentReply);
        recordDmFreeUse(handle);
        rememberDmTurn(groupId, "user", boundedWords);
        rememberDmTurn(groupId, "assistant", agentReply);
        void maybeNudgeDmSetup(event, agentReply);
        return;
      } catch {
        logger.warn("agent command failed", { groupId: redactGroupId(groupId) });
        return reply(lines.readFailed);
      }
    }
    const lookup = parseLookup(boundedWords);
    if (lookup && (lookup.kind === "quote" || !dmChat)) {
      const sent = await lookupNow(event, lookup);
      recordDmFreeUse(handle);
      rememberDmTurn(groupId, "user", boundedWords);
      if (sent.length) rememberDmTurn(groupId, "assistant", sent.join(" "));
      void maybeNudgeDmSetup(event, sent.join(" "));
      return;
    }
    const line = stockLine(boundedWords);
    if (line !== undefined) {
      reply(line);
      recordDmFreeUse(handle);
      rememberDmTurn(groupId, "user", boundedWords);
      rememberDmTurn(groupId, "assistant", line);
      void maybeNudgeDmSetup(event, line);
      return;
    }
    const research = parseDmResearch(boundedWords);
    if (research && (research.kind === "quote" || research.kind === "catalog" || !dmChat)) {
      if (research.kind !== "quote" && research.kind !== "catalog" && !checkDmRateLimit(handle, now)) {
        return reply("slow down a sec — try again in a minute.");
      }
      const sent = await lookupNow(event, research);
      recordDmFreeUse(handle);
      rememberDmTurn(groupId, "user", boundedWords);
      if (sent.length) rememberDmTurn(groupId, "assistant", sent.join(" "));
      void maybeNudgeDmSetup(event, sent.join(" "));
      return;
    }
    if (!checkDmRateLimit(handle, now)) return reply("slow down a sec — try again in a minute.");
    const currentCatalog = catalog.forTime(now);
    const needsCardContext = dmCards.has(groupId)
      && matchThemes(boundedWords).length === 0
      && namedIn(boundedWords, currentCatalog).length === 0;
    if (dmChat && (needsCardContext || !isPortfolioPrompt(boundedWords, currentCatalog))) {
      let decision = null;
      try {
        decision = await dmChat({
          message: boundedWords,
          history: [...(dmTurns.get(groupId) ?? [])],
          catalog: currentCatalog,
          walletReady: Boolean(activeWallet(handle)),
          activeCard: dmCards.get(groupId),
          now,
        });
      } catch {
        logger.warn("dm chat failed", { groupId: redactGroupId(groupId) });
      }
      if (pacing.stopped) return;
      if (decision?.action === "command") {
        rememberDmTurn(groupId, "user", boundedWords);
        await dmAnswer(event, decision.command);
        return;
      }
      if (decision?.action === "reply") {
        reply(decision.reply);
        recordDmFreeUse(handle);
        rememberDmTurn(groupId, "user", boundedWords);
        rememberDmTurn(groupId, "assistant", decision.reply);
        void maybeNudgeDmSetup(event, decision.reply);
        return;
      }
      if (decision?.action === "create_agent" && agents) {
        const parsed = parseAgentCommand(decision.agentAsk) ?? parseAgentCommand(boundedWords) ?? (() => {
          const syms = extractSymbols(`${decision.agentAsk} ${boundedWords}`, currentCatalog);
          return syms.length ? { kind: "create" as const, focus: `watch ${syms.join(" ")}` } : undefined;
        })();
        if (parsed) {
          if (parsed.kind === "create" && setupUrl && !activeWallet(handle)) {
            await sendSetup(groupId, undefined, event.messageId, handle);
            return;
          }
          const member = identities.member(app, handle) ?? handle;
          try {
            const agentReply = agentChatReply(agents, member, parsed, catalog.forTime(Date.now()), Date.now());
            reply(agentReply);
            recordDmFreeUse(handle);
            rememberDmTurn(groupId, "user", boundedWords);
            rememberDmTurn(groupId, "assistant", agentReply);
            void maybeNudgeDmSetup(event, agentReply);
            return;
          } catch {
            logger.warn("agent command failed", { groupId: redactGroupId(groupId) });
          }
        }
      }
      if (decision?.action === "price_take") {
        rememberDmTurn(groupId, "user", boundedWords);
        recordDmFreeUse(handle);
        const result = await dmPrice(event, decision.thesis, decision.scope === "portfolio", boundedWords);
        if (result.cardText) {
          rememberDmCard(groupId, result.cardText);
          rememberDmTurn(groupId, "assistant", result.cardText);
        }
        if (!result.posted && !result.noMatch) void maybeNudgeDmSetup(event);
        return;
      }
      if (research) {
        const sent = await lookupNow(event, research);
        recordDmFreeUse(handle);
        rememberDmTurn(groupId, "user", boundedWords);
        if (sent.length) rememberDmTurn(groupId, "assistant", sent.join(" "));
        void maybeNudgeDmSetup(event, sent.join(" "));
        return;
      }
    }
    rememberDmTurn(groupId, "user", boundedWords);
    recordDmFreeUse(handle);
    const result = await dmPrice(event, boundedWords, false, boundedWords);
    if (result.cardText) {
      rememberDmCard(groupId, result.cardText);
      rememberDmTurn(groupId, "assistant", result.cardText);
    }
    if (!result.posted && !result.noMatch) void maybeNudgeDmSetup(event);
  }

  /** Converts clear direct buy/short order phrasing ("buy $50 of apple") into a directional thesis for the belief reader. */
  function orderToTake(text: string): string | undefined {
    const buy = /^(?:please\s+)?(?:buy|invest|put)\s+\$?\d+(?:\.\d{1,2})?\s+(?:of|in|into|on)\s+(.+?)[.!?]*$/i.exec(text.trim());
    if (buy?.[1]) return `${buy[1].trim()} goes up`;
    const shortOrder = /^(?:please\s+)?short\s+\$?\d+(?:\.\d{1,2})?\s+(?:of|on)\s+(.+?)[.!?]*$/i.exec(text.trim());
    if (shortOrder?.[1]) return `short ${shortOrder[1].trim()}`;
    return undefined;
  }

  /**
   * A DM's take, priced now: the PortfolioBuilder reads it (with up to four of the DM's messages before it), its
   * beliefs are stamped as receipts, and its offer is decided on the DM's capped history and reserved with no await
   * between, then posted as the DM's card (postOffer). Always answered: the card, or one line saying why not. Only a
   * belief from this message, in this DM, by this member counts, and only an offer on those.
   */
  async function dmPrice(
    event: InboundMessage, take: string, forcePortfolio = false, rawWords?: string,
  ): Promise<{ posted: boolean; cardText?: string; noMatch?: boolean }> {
    const { groupId, handle } = event;
    const reply = (text: string) => post(groupId, [[text, { replyTo: event.messageId }]]);
    const now = Date.now();
    const nameOf = members.names(app, groupId);
    void transport.typing(groupId, undefined, AbortSignal.timeout(5_000)).catch(() => {});

    const cleanTake = take.slice(0, maxLlmInputChars);
    const cleanRaw = (rawWords ?? take).slice(0, maxLlmInputChars);
    // Keep the user's own phrasing first for single-asset takes so the belief reader doesn't reject third-person
    // router rewrites ("Gold rises sharply."); fall back to the router thesis when pronouns need resolution.
    const primaryText = forcePortfolio ? cleanTake : (orderToTake(cleanRaw) ?? cleanRaw);
    const normKey = primaryText.trim().toLowerCase();
    const before = storage.window(groupId, now).messages.filter((message) =>
      message.messageId !== event.messageId && message.memberId === handle && !isCommand(message.text)
      && !parseInvest(message.text) && !parseAmount(message.text) && !parseDmCommand(message.text)
      && !(agents && parseAgentCommand(commandText(message.text)))
      // Drop identical earlier text so the reader always attributes the belief to the current message.
      && message.text.trim().toLowerCase() !== normKey);

    const runBuild = async (textForBuild: string, asPortfolio: boolean) => {
      const self = { messageId: event.messageId, memberId: handle, memberName: nameOf(handle), text: textForBuild, at: event.at, replyTo: event.replyTo };
      const window: ChatWindow = {
        groupId, messages: [...before.slice(-triggerContext).map((message) => ({ ...message, memberName: nameOf(message.memberId) })), self],
      };
      const plan = await buildPortfolio({
        window, messageId: event.messageId, memberId: handle, now, history: dmHistory,
        ...(asPortfolio ? { forcePortfolio: true } : {}),
      });
      return { self, plan };
    };

    let self: { messageId: string; memberId: string; memberName: string; text: string; at: number; replyTo?: string };
    let plan: Awaited<ReturnType<PortfolioBuilder>>;
    try {
      ({ self, plan } = await runBuild(primaryText, forcePortfolio));
    } catch {
      logger.warn("portfolio build failed", { groupId: redactGroupId(groupId) });
      reply(lines.readFailed);
      return { posted: false, noMatch: true };
    }
    if (pacing.stopped) return { posted: false };
    let beliefs = plan.beliefs.filter((belief) =>
      belief.groupId === groupId && belief.memberId === handle && belief.messageIds[0] === event.messageId);
    // If primaryText yielded no beliefs and the router supplied a distinct resolved thesis (e.g. resolving "it"/"that"),
    // retry once with the router's standalone thesis.
    if (!beliefs.length && cleanTake.trim().toLowerCase() !== primaryText.trim().toLowerCase()) {
      try {
        const retried = await runBuild(cleanTake, forcePortfolio);
        const retryBeliefs = retried.plan.beliefs.filter((belief) =>
          belief.groupId === groupId && belief.memberId === handle && belief.messageIds[0] === event.messageId);
        if (retryBeliefs.length) {
          self = retried.self;
          plan = retried.plan;
          beliefs = retryBeliefs;
        }
      } catch {
        // Keep original empty result.
      }
    }
    if (pacing.stopped) return { posted: false };
    if (!beliefs.length) {
      try {
        const check = plan.decide(now);
        if (check.reply) {
          reply(check.reply);
          return { posted: false, noMatch: true };
        }
      } catch {
        // Fall through to standard noTake reply.
      }
      reply(dmLines.noTake);
      return { posted: false, noMatch: true };
    }
    // A DM's beliefs are receipts only: never logged for the social game, so no board, roast or frozen call has them.
    stampBeliefs(beliefs.filter((belief) => storage.addBelief(belief, now)));
    // No awaits from here to the reservation (postOffer).
    let decided: ReturnType<typeof plan.decide>;
    try {
      decided = plan.decide(catalog.prepareBelief ? Date.now() : now);
    } catch {
      logger.warn("portfolio build failed", { groupId: redactGroupId(groupId) });
      reply(lines.readFailed);
      return { posted: false, noMatch: true };
    }
    const { offer, reason } = decided;
    const ours = new Set(beliefs.map((belief) => belief.id));
    if (!offer) {
      reply(decided.reply ?? noOfferLine(reason ?? "no_market"));
      return { posted: false, noMatch: true };
    }
    if (!offer.beliefs.every((belief) => ours.has(belief.id)) || !ours.has(offer.basket.belief.id)) {
      logger.warn("portfolio offer outside its take", { groupId: redactGroupId(groupId) });
      reply(lines.noMarket);
      return { posted: false, noMatch: true };
    }
    const card = dmCard(offer.text, labels, transport.cardFormat === "html");
    if (card === undefined) {
      reply(lines.noMarket);
      return { posted: false, noMatch: true };
    }
    postOffer(groupId, self, offer, card, true);
    return { posted: true, cardText: offer.text.card.lines.join("\n") };
  }

  /** A DM's own words: the member's account, or a line saying a group's boards, fades and tabs are for a group. */
  async function dmAnswer(event: InboundMessage, command: DmCommand): Promise<void> {
    const { groupId } = event;
    const say = (...texts: string[]) => post(groupId, texts.map((text, index) =>
      [text, index === 0 ? { replyTo: event.messageId } : { link: true }] as const));
    const dashboard = publicUrl ? `${publicUrl}/dashboard` : undefined;
    switch (command) {
      case "help": return say(dmLines.help);
      case "group_only": return say(dmLines.groupOnly);
      case "dashboard": return answerCommand(event, "dashboard");
      case "receipts": return answerCommand(event, "receipts");
      case "access": return publicUrl ? say(dmLines.access, `${publicUrl}/access`) : say(lines.noDashboard);
      case "portfolio": {
        const now = Date.now();
        const state = readGroupState({
          db: storage.db, groupId, members, catalog: catalog.forTime(now), now, execution, social, receipts, identities,
        });
        const member = identities.member(app, event.handle) ?? event.handle;
        const mine = state.trades.filter((trade) => trade.handle === member);
        const open = mine.filter((trade) => !trade.closed);
        const closed = mine.filter((trade) => trade.closed);
        const text = callText(formatPortfolio("you", open, closed));
        let imagePng: Uint8Array | undefined;
        if (transport.app === "imessage" && open.length > 0) {
          try {
            const spent = open.reduce((sum, t) => sum + t.spentMicros, 0n);
            const value = open.reduce((sum, t) => sum + t.currentOrProceedsMicros, 0n);
            const pnl = value - spent;
            const tone = pnl > 0n ? "gain" : pnl < 0n ? "loss" : "flat";
            const sign = pnl > 0n ? "▲ +" : pnl < 0n ? "▼ −" : "";
            const absPnl = pnl < 0n ? -pnl : pnl;
            const title = open.length === 1 ? open[0]!.subject : `Portfolio (${open.length} open)`;
            const start = Number(spent) / 1e6;
            const end = Number(value) / 1e6;
            const series = Array.from({ length: 10 }, (_, i) => start + ((end - start) * i) / 9);
            imagePng = renderChatHoldingCardPng({
              title,
              valueLabel: formatMoney(value),
              pnlLabel: `${sign}${formatMoney(absPnl)}`,
              tone,
              series,
            });
          } catch {
            // Card image rendering never blocks delivering the text reply.
          }
        }
        const firstOpts = imagePng ? { replyTo: event.messageId, imagePng } : { replyTo: event.messageId };
        return post(groupId, dashboard ? [[text, firstOpts], [dashboard, { link: true }]] : [[text, firstOpts]]);
      }
      case "setup": {
        const wallet = activeWallet(event.handle);
        if (wallet) {
          const micros = balance ? await balance(wallet.walletId).catch(() => null) : null;
          if (pacing.stopped) return;
          const topUp = fundUrl(setupUrl);
          if (micros === 0n && topUp) return say(`${dmLines.setUp} ${balanceLine(0n)} ${dmLines.addFunds}`, topUp);
          return dashboard ? say(dmLines.setUp, dashboard) : say(dmLines.setUp);
        }
        return sendSetup(groupId, undefined, event.messageId, event.handle);
      }
      case "balance": {
        const wallet = activeWallet(event.handle);
        if (!wallet) return sendSetup(groupId, undefined, event.messageId, event.handle);
        const micros = balance ? await balance(wallet.walletId).catch(() => null) : null;
        if (pacing.stopped) return;
        if (micros === null) return dashboard ? say(dmLines.balanceUnknown, dashboard) : say(dmLines.balanceUnknown);
        const topUp = fundUrl(setupUrl);
        if (micros > 0n || !topUp) return say(balanceLine(micros));
        return say(`${balanceLine(micros)} ${dmLines.addFunds}`, topUp);
      }
    }
  }

  /** A 👍 in a DM: a plain call on the card it's on, asked how much. A DM has no tab to confirm. */
  async function dmReaction(event: InboundReaction): Promise<void> {
    if (!event.added || !isThumbsUp(event.emoji)) return;
    await takeCall(event, { kind: "plain" }, () => storage.card(event.groupId, event.messageId), true);
  }

  if (!catalog.prepareBelief) logger.info(botConfig.recordedPricesLog);
  const sweep = () => {
    const now = Date.now();
    storage.sweep(now);
    pruneRateBuckets(now);
  };
  sweep();
  // Reads the process stopped before: their messages are stored, so no take is lost.
  for (const groupId of storage.unreadGroups(app, Date.now())) {
    if (isDmGroup(groupId)) continue;
    // An unthreaded call waits on this read only for a message it could find a take in, never a command.
    const { messages, typed } = storage.window(groupId, Date.now());
    const takes = messages.filter((stored) => !(typed.has(stored.messageId) && isTypedCommand(groupId, stored)));
    cadence.message(groupId, Math.max(-Infinity, ...takes.map((stored) => stored.at)));
  }
  const sweepTimer = setInterval(() => {
    try {
      sweep();
    } catch {
      logger.warn("storage sweep failed");
    }
  }, botConfig.sweepMs);

  return {
    get stopped() {
      return pacing.stopped;
    },

    /**
     * Handles one inbound event. Safe to call again with the same event: nothing happens twice.
     * Throws once stopped, so an inbox keeps the event for the next start.
     */
    async receive(event: InboundEvent): Promise<void> {
      if (pacing.stopped) throw new Error("The chat loop has stopped");
      if (event.kind === "start") return start(event);
      if (event.kind === "membership") {
        if (event.joined) members.see(event.groupId, event.handle, event.fallbackName, event.at);
        else members.leave(event.groupId, event.handle);
        return;
      }
      // A DM is only ever under its private scope, so nothing of it can land in a group's records.
      const dm = event.chatKind === "dm";
      if (dm !== isDmGroup(event.groupId)) {
        logger.warn("chat kind and scope disagree", { eventId: event.eventId });
        return;
      }
      members.see(event.groupId, event.handle, event.fallbackName, Date.now(), event.kind === "message" ? event.username : undefined);
      if (event.kind === "message") await (dm ? dmMessage(event) : message(event));
      else await (dm ? dmReaction(event) : reaction(event));
    },

    /**
     * Posts a line focal starts itself (a tracking update on an open position) as a reply to `replyTo`,
     * paced like a card. Runs for both group positions and 1:1 DM positions (strictly inside their own scope).
     * Resolves to whether it was posted. A failed or ambiguous send is never retried.
     */
    async update(groupId: string, replyTo: string, text: string): Promise<boolean> {
      let posted = false;
      await pacing.enqueue(groupId, undefined, [async (signal) => {
        await transport.send(groupId, text, { replyTo }, signal);
        posted = true;
      }], () => {});
      return posted;
    },

    /**
     * Posts lines focal starts itself in a member's DM (an agent's alert, then a bare link), paced. Never in a group.
     * Resolves to whether the first line was posted; a failed send is never retried.
     */
    async notify(groupId: string, text: string, link?: string): Promise<boolean> {
      if (!isDmGroup(groupId)) return false;
      let posted = false;
      await pacing.enqueue(groupId, undefined, [
        async (signal) => {
          const sentId = await transport.send(groupId, text, {}, signal);
          recordAlertMessage(sentId);
          posted = true;
        },
        ...link ? [async (signal: AbortSignal) => {
          const sentId = await transport.send(groupId, link, { link: true }, signal);
          recordAlertMessage(sentId);
        }] : [],
      ], () => {});
      return posted;
    },

    /**
     * Posts a line the tracker's outbox owns, preserving the source's thread. Unlike `announce`, a
     * failure throws its typed ChatSendError, so the outbox can retry only a send proved not to post.
     */
    async deliver(groupId: string, text: string, options: { replyTo?: string; topicId?: number } = {}): Promise<string> {
      if (isDmGroup(groupId)) throw new ChatSendError(false);
      let posted: string | undefined;
      let failure: unknown;
      await pacing.enqueue(groupId, options.topicId, [async (signal) => {
        posted = await transport.send(groupId, text, { ...options, requireReply: options.replyTo !== undefined }, signal);
      }], (error) => { failure = error; });
      if (failure !== undefined) throw failure;
      if (posted === undefined) throw new ChatSendError(false);
      return posted;
    },

    /**
     * Posts a line focal starts itself in the group (a roast), paced, as a reply to
     * `replyTo` when given. Resolves to the posted message's ID, or undefined when it wasn't posted.
     */
    async announce(groupId: string, text: string, replyTo?: string): Promise<string | undefined> {
      if (isDmGroup(groupId)) return undefined;
      let posted: string | undefined;
      await pacing.enqueue(groupId, undefined, [async (signal) => {
        posted = await transport.send(groupId, text, replyTo === undefined ? {} : { replyTo }, signal);
      }], () => {});
      return posted;
    },

    /**
     * Resolves once every running read and every queued line is done, including the lines a read
     * queued. With `instant`, that's everything a received event set off.
     */
    async flush(): Promise<void> {
      do {
        await cadence.flush();
        await pacing.flush();
      } while (cadence.busy || pacing.busy);
    },

    async stop(): Promise<void> {
      clearInterval(sweepTimer);
      await Promise.all([pacing.stop(), cadence.stop()]);
    },
  };
}

export type ChatLoop = ReturnType<typeof createChatLoop>;

// ── The group's tab ──────────────────────────────────────────────────────────────────────────────────────────────────
// focal keeps who owes whom in the group, pairwise. Money on chain moves only from the payer's own focal wallet, the
// same one their calls trade from, and only after the payer's own 👍 (or "confirm") on focal's readback of exactly who
// and how much: "pay sam" settles a tab, "send sam $20" is money owed or not. One paid any other way is settled by the
// creditor's word (their "x paid me", or their 👍 on the debtor's claim). Names are resolved only against the group's own roster and fail closed: an
// unknown or ambiguous name is answered, never guessed, and someone who never spoke there is never on a bill. An "@name"
// is only ever a Telegram username a member of the group has. An iMessage chat shows or changes nothing on its tab until
// it's positively known to be a group. Tabs never
// touch the trading boards or the belief receipts; the one bridge is the nudge's roast of a call made since the tab opened.

const tabDay = 24 * 3_600_000;
/** Who's spoken lately, for "split 84 4 ways". */
const speakerWindowMs = tabDay;

interface TabFlowDeps {
  tabs: TabLoopDeps;
  chatApp: ChatApp;
  members: ChatMembers;
  logger: Pick<Console, "warn">;
  answer: (groupId: string, topicId: number | undefined, texts: readonly (readonly [string, SendOptions])[]) => Promise<string>;
  recentTrade: (groupId: string, memberHandle: string, sinceMs: number) => RecentTrade | null;
  /** The setup line and link for a member with no wallet (setupTexts), in reply to `replyTo`. */
  setup: (
    groupId: string, topicId: number | undefined, replyTo: string, handle: string, say: SetupLines,
  ) => Promise<(readonly [string, SendOptions])[]>;
}

/** One person in the group, as the tab resolves names against them. */
interface RosterEntry {
  handle: string;
  /** How focal names them in this chat: "maya", or "maya …1234" when two read alike. */
  name: string;
  /** Lowercased, without the digits that tell two alike apart. */
  base: string;
  digits: string;
  /** Their Telegram username, lowercased without its "@". */
  username?: string;
}

type Resolved = { handles: string[] } | { line: string; unknown: boolean };

/** A demo payment's short code: the ID's start, through its first digit so "confirm <code>" always reads as one. */
export function settlementCode(id: string): string {
  const digit = id.search(/\d/);
  return id.slice(0, Math.max(6, digit + 1)).toLowerCase();
}

function createTabFlow({ tabs, chatApp, members, logger, answer, recentTrade, setup }: TabFlowDeps) {
  const { store, payments } = tabs;
  const scopeOf = (groupId: string): TabScope => ({ app: tabs.app, groupId });
  /** Who spoke in each group in the last day, by handle, oldest first. */
  const speakers = new Map<string, Map<string, number>>();
  const verifiedGroups = new Set<string>();

  function heard(groupId: string, handle: string, at: number): void {
    const group = speakers.get(groupId) ?? new Map<string, number>();
    group.delete(handle);
    group.set(handle, at);
    speakers.set(groupId, group);
  }

  function recentSpeakers(groupId: string, now: number): string[] {
    const group = speakers.get(groupId);
    if (!group) return [];
    for (const [handle, at] of group) if (now - at > speakerWindowMs) group.delete(handle);
    return [...group.keys()];
  }

  /**
   * Nothing on the tab is shown or changed in a chat not known to be a group. Only a positive answer is kept, and an
   * iMessage chat with no way to ask is never one.
   */
  async function verified(groupId: string): Promise<boolean> {
    if (verifiedGroups.has(groupId)) return true;
    if (!tabs.onGroupVerified) return chatApp !== "imessage" && tabs.app !== "imessage";
    const ok = await tabs.onGroupVerified(groupId).catch(() => false);
    if (ok) verifiedGroups.add(groupId);
    return ok;
  }

  function roster(groupId: string): RosterEntry[] {
    const usernames = members.usernames(groupId);
    return members.list(chatApp, groupId).map(({ handle, name }) => ({
      handle, name, base: name.replace(/ …\d{4}$/u, "").toLowerCase(), digits: handleFallback(handle),
      ...usernames.has(handle) && { username: usernames.get(handle) },
    }));
  }

  /** "who's jo?", but never an "@name": that's raw text from the chat, so it isn't repeated. */
  const unknown = (phrase: string) =>
    ({ line: phrase.includes("@") ? tabLines.unknownMention : tabLines.unknownName(phrase), unknown: true });

  /**
   * Name words to people, longest name first ("mary jane" before "mary"): "me" is the speaker, "@maya" the one member
   * here with that Telegram username, anyone else one person in this group's roster by name or by "…1234".
   */
  function resolve(people: readonly RosterEntry[], actor: string, words: readonly string[]): Resolved {
    const handles: string[] = [];
    for (let i = 0; i < words.length;) {
      const word = words[i]!;
      if (word === "me" || word === "myself") {
        handles.push(actor);
        i++;
        continue;
      }
      if (word.startsWith("@")) {
        const found = people.filter((person) => person.username === word.slice(1));
        if (found.length !== 1) return unknown(word);
        handles.push(found[0]!.handle);
        i++;
        continue;
      }
      let matched = false;
      for (let size = Math.min(3, words.length - i); size >= 1 && !matched; size--) {
        if (words.slice(i, i + size).some((part) => part.startsWith("@"))) continue;
        const phrase = words.slice(i, i + size).join(" ").replace(/^\.\.\./, "…");
        const found = people.filter((person) => person.base === phrase || person.name.toLowerCase() === phrase || person.digits === phrase);
        if (found.length > 1) return { line: tabLines.ambiguous(phrase, found.map((person) => person.name)), unknown: false };
        if (found.length === 1) {
          handles.push(found[0]!.handle);
          i += size;
          matched = true;
        }
      }
      if (!matched) return unknown(word);
    }
    return { handles };
  }

  /** One person from name words, or why not. */
  function resolveOne(people: readonly RosterEntry[], actor: string, words: readonly string[]): { handle: string } | { line: string; unknown: boolean } {
    const resolved = resolve(people, actor, words);
    if ("line" in resolved) return resolved;
    const unique = [...new Set(resolved.handles)];
    return unique.length === 1 ? { handle: unique[0]! } : unknown(words.join(" "));
  }

  /** A payment on chain or on paper hanging on `replyTo`, still waiting on its payer. */
  function awaitingPayer(groupId: string, replyTo: string | undefined): TabSettlement | undefined {
    if (replyTo === undefined) return undefined;
    const pending = store.findPendingByReply(scopeOf(groupId), replyTo);
    return pending?.kind === "settlement" && pending.settlement.rail !== "external" ? pending.settlement : undefined;
  }

  /**
   * Whether the tab takes a line: anything said to focal, and any line whose one named person is in the group. A line
   * not said to focal naming nobody here ("pay lee", "pay attention") is chat, so it goes on to the reader. A bare
   * "confirm" or "send it" is taken only in reply to a payment waiting on its payer: anywhere else it's chat.
   */
  function claims(groupId: string, actor: string, { command, addressed }: ParsedTab, replyTo?: string): boolean {
    if (command.kind === "confirm" && command.id === undefined) return awaitingPayer(groupId, replyTo) !== undefined;
    const named = command.kind === "iou" ? command.debtor
      : command.kind === "pay" || command.kind === "send" || command.kind === "paid_claim" ? command.to
      : command.kind === "paid_me" ? command.from
      : command.kind === "nudge" ? command.who
      : undefined;
    if (addressed || !named) return true;
    const found = resolveOne(roster(groupId), actor, named);
    return !("line" in found && found.unknown);
  }

  const balanceLine = (nameOf: (handle: string) => string) => (balance: PairBalance): BalanceLine => ({
    from: nameOf(balance.fromHandle), to: nameOf(balance.toHandle), amountCents: balance.amountCents, since: balance.oldestOpenAt,
  });
  const owing = (balances: readonly PairBalance[]) => balances.filter((balance) => balance.amountCents > 0n);
  const labelOf = (expense: TabExpense) => expense.label || undefined;

  /** A bill line from its stored shares. */
  function billLine(expense: TabExpense, nameOf: (handle: string) => string, remainderCents: bigint): string {
    const others: ShareLine[] = expense.shares.filter((share) => share.memberHandle !== expense.payerHandle)
      .map((share) => ({ name: nameOf(share.memberHandle), cents: share.shareCents }));
    if (expense.shares.length === 1 && others.length === 1) {
      return iouLine(others[0]!.name, nameOf(expense.payerHandle), expense.totalCents, labelOf(expense));
    }
    return splitLine(expense.totalCents, labelOf(expense), nameOf(expense.payerHandle), others, remainderCents);
  }

  /**
   * A tab command, already known to be fresh and recent. Every answer is a reply to it; an unknown name in a line not
   * said to focal ("pay attention") stays chat.
   */
  async function message(event: InboundMessage, { command, addressed }: ParsedTab): Promise<void> {
    const { groupId, topicId, handle: actor } = event;
    const scope = scopeOf(groupId);
    const now = Date.now();
    const nameOf = members.names(chatApp, groupId);
    const replyOptions: SendOptions = { replyTo: event.messageId, topicId };
    const say = async (...texts: string[]) => answer(groupId, topicId, texts.map((text, index) =>
      [text, index === 0 ? replyOptions : { topicId }] as const));
    const reply = (...texts: string[]) => void say(...texts).catch(() => logger.warn("tab reply failed", { groupId }));
    // Not even a balance in a chat that may be a 1:1.
    if (!(await verified(groupId))) return;
    const people = roster(groupId);
    /** A name that didn't resolve: answered when it's plainly a tab line, quiet when it may be chat. */
    const refuse = (failed: { line: string; unknown: boolean }, quietIfUnknown: boolean) => {
      if (failed.unknown && quietIfUnknown && !addressed) return;
      reply(failed.line);
    };

    switch (command.kind) {
      case "group_tabs":
        return reply(tabsLine(owing(store.getSnapshot(scope, now).balances).map(balanceLine(nameOf)), now));
      case "my_tab": {
        const mine = owing(store.getMemberBalances(scope, actor, now));
        return reply(myTabLine(nameOf(actor), mine.filter((b) => b.fromHandle === actor).map(balanceLine(nameOf)),
          mine.filter((b) => b.toHandle === actor).map(balanceLine(nameOf)), now));
      }
      case "too_big": return reply(tabLines.typo);
      case "raw_address_refusal": return reply(tabLines.rawAddress);
      case "split_who": return reply(tabLines.waysMismatch(command.amountCents));
    }

    switch (command.kind) {
      case "split": {
        const spec = splitSpec(command, people, actor);
        if ("line" in spec) return refuse(spec, false);
        return logBill(event, spec.spec, command.label, nameOf);
      }
      case "iou": {
        const debtor = resolveOne(people, actor, command.debtor);
        if ("line" in debtor) return refuse(debtor, true);
        if (debtor.handle === actor) return reply(tabLines.selfOnly);
        return logBill(event, { kind: "iou", totalCents: command.amountCents, debtorHandle: debtor.handle }, command.label, nameOf);
      }
      case "split_ways": {
        const inChat = recentSpeakers(groupId, now);
        const everyone = [actor, ...inChat.filter((handle) => handle !== actor)];
        if (everyone.length !== command.ways) return reply(tabLines.waysMismatch(command.amountCents));
        const created = store.createExpense({
          scope, eventId: event.eventId, payerHandle: actor, label: command.label ?? "", now, status: "pending",
          spec: { kind: "equal", totalCents: command.amountCents, participantHandles: everyone },
        });
        if (!created.ok) return reply(tabLines.typo);
        if (created.duplicate) return;
        const each = created.expense.shares.find((share) => share.memberHandle !== actor)?.shareCents ?? 0n;
        const posted = await say(waysReadback(command.amountCents, command.label, command.ways, nameOf(actor),
          everyone.map(nameOf), each, created.remainderCents)).catch(() => undefined);
        if (posted) store.attachExpenseReply(created.expense.id, posted);
        return;
      }
      case "nudge": return nudge(event, command, people, nameOf, addressed);
      case "pay": return pay(event, command, people, nameOf, addressed);
      case "send": return send(event, command, people, nameOf, addressed);
      case "paid_claim": {
        const creditor = resolveOne(people, actor, command.to);
        if ("line" in creditor) return refuse(creditor, true);
        if (creditor.handle === actor) return reply(tabLines.selfOnly);
        const owed = store.getPairBalance(scope, actor, creditor.handle, now)?.amountCents ?? 0n;
        if (owed <= 0n) return reply(tabLines.youOweNothing(nameOf(creditor.handle)));
        const amountCents = command.amountCents ?? owed;
        if (amountCents > owed) return reply(tabLines.overOwed(nameOf(actor), owed));
        const result = store.createSettlement({
          scope, requestEventId: event.eventId, payerHandle: actor, payeeHandle: creditor.handle, amountCents,
          rail: "external", note: command.rail ?? null, now,
        });
        if (!result.ok) return reply(result.code === "overpayment" ? tabLines.inFlight : tabLines.typo);
        if (result.duplicate) return;
        const posted = await say(tabLines.claim(nameOf(actor), nameOf(creditor.handle), amountCents, command.rail))
          .catch(() => undefined);
        if (posted) store.attachSettlementReply(result.settlement.id, posted);
        return;
      }
      case "paid_me": {
        const debtor = resolveOne(people, actor, command.from);
        if ("line" in debtor) return refuse(debtor, true);
        if (debtor.handle === actor) return reply(tabLines.selfOnly);
        const owed = store.getPairBalance(scope, debtor.handle, actor, now)?.amountCents ?? 0n;
        if (owed <= 0n) return reply(tabLines.owesNothing(nameOf(debtor.handle), "you"));
        const amountCents = command.amountCents ?? owed;
        if (amountCents > owed) return reply(tabLines.overOwed(nameOf(debtor.handle), owed));
        // The creditor's own word: settled at once, under this message.
        const result = store.createSettlement({
          scope, requestEventId: event.eventId, payerHandle: debtor.handle, payeeHandle: actor, amountCents,
          rail: "external", note: command.rail ?? null, now, immediate: true, confirmEventId: event.eventId,
        });
        if (!result.ok) return reply(result.code === "overpayment" ? tabLines.inFlight : tabLines.typo);
        if (result.duplicate) return;
        return reply(tabLines.settled(nameOf(debtor.handle), nameOf(actor), result.remainingCents));
      }
      case "received": {
        const settlement = command.id === undefined
          ? event.replyTo === undefined ? undefined : store.findSettlementByReply(scope, event.replyTo)
          : byCode(scope, command.id, ["external"]);
        if (!settlement || settlement.rail !== "external") return addressed && command.id !== undefined ? reply(tabLines.noConfirm) : undefined;
        return confirmExternal(event, settlement, nameOf);
      }
      case "confirm": {
        const settlement = command.id === undefined ? awaitingPayer(groupId, event.replyTo) : byCode(scope, command.id, ["demo", "usdc"]);
        if (!settlement) return addressed && command.id !== undefined ? reply(tabLines.noConfirm) : undefined;
        return confirmPayment(event, settlement, nameOf);
      }
      case "undo": return undo(event, nameOf, addressed);
      case "dispute": {
        const expense = event.replyTo === undefined ? undefined : store.findExpenseByReply(scope, event.replyTo);
        if (!expense || expense.status === "void") return;
        const result = store.disputeExpense(scope, actor, event.replyTo!, now);
        if (!result.ok) return result.code === "already_settling" ? reply(tabLines.tooLateSettled) : undefined;
        return reply(tabLines.disputed(nameOf(actor), nameOf(expense.payerHandle)));
      }
    }
  }

  /**
   * A split's people and values to the ledger's spec, checked the way the chat would say it's wrong: the payer is
   * always in an even or weighted split, gets what's left of a custom one, and percentages add up to 100.
   */
  function splitSpec(
    command: Extract<TabCommand, { kind: "split" }>, people: readonly RosterEntry[], actor: string,
  ): { spec: SplitSpec } | { line: string; unknown: boolean } {
    const listed: { handle: string; value?: TabEntry["value"] }[] = [];
    for (const entry of command.entries) {
      const resolved = resolve(people, actor, entry.words);
      if ("line" in resolved) return resolved;
      resolved.handles.forEach((handle, index) =>
        listed.push({ handle, ...index === resolved.handles.length - 1 && entry.value ? { value: entry.value } : {} }));
    }
    const typo = { line: tabLines.typo, unknown: false };
    const self = { line: tabLines.selfOnly, unknown: false };
    const totalCents = command.amountCents;
    if (!listed.some((person) => person.handle !== actor)) return self;
    const kind = listed.find((person) => person.value)?.value?.kind;
    if (kind === undefined) {
      return { spec: { kind: "equal", totalCents, participantHandles: [...new Set([actor, ...listed.map((person) => person.handle)])] } };
    }
    if (new Set(listed.map((person) => person.handle)).size !== listed.length) return typo;
    if (kind === "cents") {
      const amounts = listed.flatMap((person) => (person.value?.kind === "cents" ? [{ handle: person.handle, cents: person.value.cents }] : []));
      // Only the payer may go without an amount: they get what's left.
      if (listed.some((person) => !person.value && person.handle !== actor)) return typo;
      const payerIncluded = amounts.some((amount) => amount.handle === actor);
      const sum = amounts.reduce((total, amount) => total + amount.cents, 0n);
      if (sum > totalCents || (payerIncluded && sum !== totalCents)) return { line: tabLines.overTotal(sum, totalCents), unknown: false };
      return { spec: { kind: "custom", totalCents, amounts, payerIncluded } };
    }
    if (kind === "weight") {
      const weights = listed.map((person) => ({ handle: person.handle, weight: person.value?.kind === "weight" ? person.value.weight : 1 }));
      if (!weights.some((weight) => weight.handle === actor)) weights.unshift({ handle: actor, weight: 1 });
      return { spec: { kind: "weights", totalCents, weights } };
    }
    if (listed.some((person) => !person.value)) return typo;
    const weights = listed.map((person) => ({ handle: person.handle, weight: person.value?.kind === "percent" ? person.value.basisPoints : 0 }));
    const basisPoints = weights.reduce((total, weight) => total + weight.weight, 0);
    if (basisPoints !== 10_000) return { line: tabLines.percentOff(basisPoints), unknown: false };
    return { spec: { kind: "weights", totalCents, weights } };
  }

  /** Logs a bill under its message and reads it back: "i keep the tab." the first time, the bank quip on a streak. */
  async function logBill(
    event: InboundMessage, spec: SplitSpec, label: string | undefined, nameOf: (handle: string) => string,
  ): Promise<void> {
    const { groupId, topicId, handle: actor } = event;
    const scope = scopeOf(groupId);
    const now = Date.now();
    const created = store.createExpense({ scope, eventId: event.eventId, payerHandle: actor, label: label ?? "", spec, status: "open", now });
    const replyOptions: SendOptions = { replyTo: event.messageId, topicId };
    if (!created.ok) {
      const line = created.code === "no_others" || created.code === "self_iou" ? tabLines.selfOnly : tabLines.typo;
      return void answer(groupId, topicId, [[line, replyOptions]]).catch(() => logger.warn("tab reply failed", { groupId }));
    }
    if (created.duplicate) return;
    const texts: (readonly [string, SendOptions])[] = [
      ...created.firstInGroup ? [[tabLines.firstTab, replyOptions] as const] : [],
      [billLine(created.expense, nameOf, created.remainderCents), created.firstInGroup ? { topicId } : replyOptions],
    ];
    const posted = await answer(groupId, topicId, texts).catch(() => undefined);
    if (posted) store.attachExpenseReply(created.expense.id, posted);
    if (created.bankQuipAllowed) {
      store.markBankQuipSent(scope, actor, now);
      void answer(groupId, topicId, [[bankQuip(nameOf(actor), created.payerStreak), { topicId }]]).catch(() => {});
    }
  }

  /** The debtor's biggest tab, or the one they owe the nudger, by the age of what's owed. Once a day per debtor. */
  async function nudge(
    event: InboundMessage, command: Extract<TabCommand, { kind: "nudge" }>, people: readonly RosterEntry[],
    nameOf: (handle: string) => string, addressed: boolean,
  ): Promise<void> {
    const { groupId, topicId, handle: actor } = event;
    const scope = scopeOf(groupId);
    const now = Date.now();
    const say = (text: string) => void answer(groupId, topicId, [[text, { replyTo: event.messageId, topicId }]])
      .catch(() => logger.warn("tab reply failed", { groupId }));
    const who = resolveOne(people, actor, command.who);
    if ("line" in who) return who.unknown && !addressed ? undefined : say(who.line);
    const owes = owing(store.getMemberBalances(scope, who.handle, now)).filter((balance) => balance.fromHandle === who.handle);
    if (!owes.length) return say(tabLines.square(nameOf(who.handle)));
    const target = owes.find((balance) => balance.toHandle === actor)
      ?? owes.reduce((most, balance) => (balance.amountCents > most.amountCents ? balance : most));
    if (!store.claimNudgeCooldown(scope, who.handle, now)) return say(tabLines.alreadyNudged(nameOf(who.handle)));
    const days = daysSince(target.oldestOpenAt, now);
    const trade = days >= 3 && days <= 7 ? recentTrade(groupId, who.handle, target.oldestOpenAt) : null;
    say(nudgeLine(nameOf(who.handle), nameOf(target.toHandle), target.amountCents, target.oldestOpenAt, now, trade));
  }

  /**
   * "pay sam 21": what the payer owes sam, all of it when no amount is said, never more. Read back for the payer's 👍
   * (requestPayment).
   */
  async function pay(
    event: InboundMessage, command: Extract<TabCommand, { kind: "pay" }>, people: readonly RosterEntry[],
    nameOf: (handle: string) => string, addressed: boolean,
  ): Promise<void> {
    const { groupId, topicId, handle: actor } = event;
    const now = Date.now();
    const say = (text: string) => void answer(groupId, topicId, [[text, { replyTo: event.messageId, topicId }]])
      .catch(() => logger.warn("tab reply failed", { groupId }));
    const creditor = resolveOne(people, actor, command.to);
    if ("line" in creditor) return creditor.unknown && !addressed ? undefined : say(creditor.line);
    if (creditor.handle === actor) return say(tabLines.selfOnly);
    const owed = store.getPairBalance(scopeOf(groupId), actor, creditor.handle, now)?.amountCents ?? 0n;
    if (owed <= 0n) return say(tabLines.youOweNothing(nameOf(creditor.handle)));
    const amountCents = command.amountCents ?? owed;
    if (amountCents > owed) return say(tabLines.overOwed(nameOf(actor), owed));
    return requestPayment(event, creditor.handle, amountCents, "tab", undefined, nameOf);
  }

  /** "send sam $20 for coffee": money to a member of this group, owed or not. It never touches the tab. */
  async function send(
    event: InboundMessage, command: Extract<TabCommand, { kind: "send" }>, people: readonly RosterEntry[],
    nameOf: (handle: string) => string, addressed: boolean,
  ): Promise<void> {
    const { groupId, topicId, handle: actor } = event;
    const say = (text: string) => void answer(groupId, topicId, [[text, { replyTo: event.messageId, topicId }]])
      .catch(() => logger.warn("tab reply failed", { groupId }));
    const payee = resolveOne(people, actor, command.to);
    if ("line" in payee) return payee.unknown && !addressed ? undefined : say(payee.line);
    if (payee.handle === actor) return say(tabLines.selfOnly);
    return requestPayment(event, payee.handle, command.amountCents, "send", command.label, nameOf);
  }

  /**
   * A payment kept and read back for its payer's 👍, never sent on the asking alone. Live, everything the send needs is
   * checked first, so none is left waiting that can't go: on-chain sends on, the payer's own focal wallet (else the
   * setup link) and the payee's, neither paused, and the single-send cap. In the demo it's paper. No link to sign on: the 👍 is the go.
   */
  async function requestPayment(
    event: InboundMessage, payeeHandle: string, amountCents: bigint, purpose: SettlementPurpose, label: string | undefined,
    nameOf: (handle: string) => string,
  ): Promise<void> {
    const { groupId, topicId, handle: actor } = event;
    const scope = scopeOf(groupId);
    const replyOptions: SendOptions = { replyTo: event.messageId, topicId };
    const say = (text: string) => void answer(groupId, topicId, [[text, replyOptions]]).catch(() => logger.warn("tab reply failed", { groupId }));
    const payee = nameOf(payeeHandle);
    const isSend = purpose === "send";
    const live = payments.mode !== "demo";
    if (live) {
      if (!payments.canCreateLivePay) return say(tabLines.liveOff(payee, isSend));
      const payerWallet = await payments.walletStatusFor(scope, actor);
      if (payerWallet === "paused") return say(tabLines.paused);
      if (payerWallet === "missing") return sendToSetup(groupId, topicId, event.messageId, actor);
      const payeeWallet = await payments.walletStatusFor(scope, payeeHandle);
      if (payeeWallet === "paused") return say(tabLines.payeePaused(payee));
      if (payeeWallet === "missing") return say(tabLines.payeeNoWallet(payee, isSend));
      if (amountCents > payments.maxLiveTransferCents) return say(tabLines.overLimit(payments.maxLiveTransferCents));
    }
    const result = payments.createSettlement({
      scope, requestEventId: event.eventId, payerHandle: actor, payeeHandle, amountCents, rail: live ? "usdc" : "demo",
      purpose, note: label ?? null, now: Date.now(),
    });
    if (!result.ok) {
      if (result.code === "payment_limit") return say(tabLines.overLimit(payments.maxLiveTransferCents));
      return say(result.code === "overpayment" ? tabLines.inFlight : tabLines.typo);
    }
    if (result.duplicate) return;
    const { settlement } = result;
    const readback = live
      ? tabLines.payReadback(nameOf(actor), payee, amountCents, label)
      : tabLines.demoReadback(nameOf(actor), payee, amountCents, settlementCode(settlement.id), label);
    const posted = await answer(groupId, topicId, [[readback, replyOptions]]).catch(() => undefined);
    if (!posted) return;
    store.attachSettlementReply(settlement.id, posted);
    tabs.onPayMessage?.({
      groupId, messageId: posted, settlementId: settlement.id, payUrl: payments.payUrlFor(settlement.id), amountCents,
      payerHandle: actor, payeeHandle, purpose,
    });
  }

  /** The payer has no focal wallet: the setup line and, where there is one, the link. Never throws. */
  async function sendToSetup(groupId: string, topicId: number | undefined, replyTo: string, handle: string): Promise<void> {
    const texts = await setup(groupId, topicId, replyTo, handle, tabLines.walletSetup).catch(() => []);
    if (texts.length) void answer(groupId, topicId, texts).catch(() => logger.warn("tab reply failed", { groupId }));
  }

  /** A requested payment on one of these rails in the group, by its code (settlementCode) or whole ID. */
  function byCode(scope: TabScope, code: string, rails: readonly TabSettlement["rail"][]): TabSettlement | undefined {
    const wanted = code.toLowerCase();
    const found = store.getSnapshot(scope).settlements
      .filter((settlement) => rails.includes(settlement.rail) && settlement.status === "requested" && settlement.id.toLowerCase().startsWith(wanted));
    return found.length === 1 ? found[0] : undefined;
  }

  /** The creditor confirms a claim: "got it", "received" or a 👍. Only theirs counts; anyone else's is quiet. */
  async function confirmExternal(event: InboundMessage | InboundReaction, settlement: TabSettlement, nameOf: (handle: string) => string): Promise<void> {
    const { groupId } = event;
    const result = store.confirmExternalSettlement(scopeOf(groupId), event.handle, {
      settlementId: settlement.id, confirmEventId: event.eventId, now: Date.now(),
    });
    if (!result.ok || result.duplicate) return;
    settledReply(event, result.settlement, result.remainingCents, nameOf);
  }

  /** Payments being sent right now, so a 👍 and a "confirm" together run one send and get one answer. */
  const sending = new Set<string>();

  /**
   * The payer's go on a readback (a 👍, "confirm", "send it" or "confirm <code>"): the payment leaves their own focal
   * wallet, or moves on paper in the demo. Only the payer's go counts; anyone else's is quiet.
   */
  async function confirmPayment(event: InboundMessage | InboundReaction, settlement: TabSettlement, nameOf: (handle: string) => string): Promise<void> {
    if (event.handle !== settlement.payerHandle || sending.has(settlement.id)) return;
    sending.add(settlement.id);
    let result: ExecutePaymentResult;
    try {
      result = await payments.executePayment({
        scope: scopeOf(event.groupId), settlementId: settlement.id, actorHandle: event.handle, confirmEventId: event.eventId,
        now: Date.now(),
      });
    } catch {
      result = { ok: false, code: "relay_failed", message: "the payment failed." };
    } finally {
      sending.delete(settlement.id);
    }
    const topicId = event.kind === "message" ? event.topicId : undefined;
    if (!result.ok && result.code === "no_payer_wallet") return sendToSetup(event.groupId, topicId, event.messageId, event.handle);
    const texts = paymentAnswer(settlement, result, nameOf);
    if (!texts.length) return;
    void answer(event.groupId, topicId, texts.map(([text, link], index) =>
      [text, link ? { link: true, topicId } : index === 0 ? { replyTo: event.messageId, topicId } : { topicId }] as const))
      .catch(() => logger.warn("tab reply failed", { groupId: event.groupId }));
  }

  /** What the group hears after a payer's go: [text, isLink] lines, none for a go that wasn't theirs or already done. */
  function paymentAnswer(asked: TabSettlement, result: ExecutePaymentResult, nameOf: (handle: string) => string): [string, boolean][] {
    const payee = nameOf(asked.payeeHandle);
    const isSend = asked.purpose === "send";
    if (!result.ok) {
      switch (result.code) {
        case "insufficient_balance": {
          const topUp = fundUrl(tabs.publicUrl ? `${tabs.publicUrl.replace(/\/+$/, "")}/setup` : undefined, asked.amountCents * 10_000n);
          return topUp ? [[tabLines.notEnough, false], [topUp, true]] : [[tabLines.notEnough, false]];
        }
        case "insufficient_sol": return [[tabLines.notEnoughSol, false]];
        case "balance_changed": return [[isSend ? tabLines.expired : tabLines.tabChanged(payee), false]];
        case "signer_paused": return [[tabLines.paused, false]];
        case "payee_paused": return [[tabLines.payeePaused(payee), false]];
        case "expired": return [[tabLines.expired, false]];
        case "over_cap": return [[tabLines.overLimit(payments.maxLiveTransferCents), false]];
        case "live_payments_disabled": return [[tabLines.liveOff(payee, isSend), false]];
        case "no_payee_wallet": return [[tabLines.payeeNoWallet(payee, isSend), false]];
        case "relay_failed": return [[tabLines.relayFailed(isSend), false]];
        default: return [];
      }
    }
    if (result.alreadySettled) return [];
    const { settlement, remainingCents } = result;
    const payer = nameOf(settlement.payerHandle);
    const label = settlement.note ?? undefined;
    if (settlement.rail !== "usdc") {
      return [[isSend ? tabLines.sent(payer, payee, settlement.amountCents, label, false)
        : tabLines.settled(payer, payee, remainingCents), false]];
    }
    const link: [string, boolean][] = result.explorerUrl ? [[result.explorerUrl, true]] : [];
    if (settlement.status !== "settled") return [[tabLines.finalizing(payer, payee, settlement.amountCents), false], ...link];
    return [[isSend ? tabLines.sent(payer, payee, settlement.amountCents, label, true)
      : tabLines.paidOnChain(payer, payee, settlement.amountCents, remainingCents), false], ...link];
  }

  function settledReply(event: InboundMessage | InboundReaction, settlement: TabSettlement, remainingCents: bigint, nameOf: (handle: string) => string): void {
    const topicId = event.kind === "message" ? event.topicId : undefined;
    void answer(event.groupId, topicId, [[
      tabLines.settled(nameOf(settlement.payerHandle), nameOf(settlement.payeeHandle), remainingCents), { replyTo: event.messageId, topicId },
    ]]).catch(() => logger.warn("tab reply failed", { groupId: event.groupId }));
  }

  /**
   * "undo" or "drop it": the bill replied to, else the speaker's newest within a day, even one whose readback never
   * posted. Only its payer drops it.
   */
  async function undo(event: InboundMessage, nameOf: (handle: string) => string, addressed: boolean): Promise<void> {
    const { groupId, topicId, handle: actor } = event;
    const scope = scopeOf(groupId);
    const now = Date.now();
    const say = (text: string) => void answer(groupId, topicId, [[text, { replyTo: event.messageId, topicId }]])
      .catch(() => logger.warn("tab reply failed", { groupId }));
    const replied = event.replyTo === undefined ? undefined : store.findExpenseByReply(scope, event.replyTo);
    const expense = replied ?? (event.replyTo === undefined
      ? store.getSnapshot(scope, now).expenses.filter((candidate) => candidate.payerHandle === actor
        && (candidate.status === "open" || candidate.status === "pending" || candidate.status === "disputed")
        && now - candidate.createdAt <= tabDay).at(-1)
      : undefined);
    if (!expense || expense.status === "void") return addressed || replied ? say(tabLines.nothingToDrop) : undefined;
    // The ledger finds a bill by the message it hangs on. One whose readback never posted hangs on this undo, its payer's
    // first line to name it since.
    if (expense.replyMessageId === null) store.attachExpenseReply(expense.id, event.messageId);
    const anchor = store.getExpense(expense.id)?.replyMessageId;
    if (!anchor) return;
    const result = store.undoExpense(scope, actor, anchor, now);
    if (!result.ok) {
      if (result.code === "forbidden") return say(tabLines.onlyPayer(nameOf(expense.payerHandle)));
      if (result.code === "already_settling") return say(tabLines.tooLateSettled);
      if (result.code === "too_late") return say(tabLines.tooOld);
      return;
    }
    say(tabLines.dropped(expense.totalCents, labelOf(expense)));
  }

  /** A 👍 on a line the tab waits on; true when it was one, so it's never taken as a call on a card. */
  async function reaction(event: InboundReaction): Promise<boolean> {
    const scope = scopeOf(event.groupId);
    const pending = store.findPendingByReply(scope, event.messageId);
    if (!pending) return false;
    if (!(await verified(event.groupId))) return true;
    const nameOf = members.names(chatApp, event.groupId);
    if (pending.kind === "expense") {
      const result = store.confirmPendingExpense(scope, event.handle, event.messageId, Date.now());
      if (!result.ok) return true;
      const expense = store.getExpense(result.expense.id) ?? result.expense;
      const remainder = expense.shares.find((share) => share.memberHandle === expense.payerHandle)?.shareCents ?? 0n;
      const each = expense.shares.find((share) => share.memberHandle !== expense.payerHandle)?.shareCents ?? 0n;
      void answer(event.groupId, undefined, [[billLine(expense, nameOf, remainder > each ? remainder - each : 0n), { replyTo: event.messageId }]])
        .catch(() => logger.warn("tab reply failed", { groupId: event.groupId }));
      return true;
    }
    if (pending.settlement.rail === "external") await confirmExternal(event, pending.settlement, nameOf);
    else await confirmPayment(event, pending.settlement, nameOf);
    return true;
  }

  return { heard, claims, message, reaction };
}
