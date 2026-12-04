// Bluff's chat loop, the same on every chat app: read the group, offer a card, take calls, and hand
// bill events to the bill flow. The transport (Telegram or iMessage through messages.dev) only moves messages.
//
// What survives a restart: stored messages (a group with any newer than its last read is read again
// on start), each card and when it was posted, and each call. A call's claim and its confirmation are
// recorded together, and a call redelivered after a crash is finished under that confirmation.
// What doesn't, and fails closed: a queued line (a reply or a card not yet sent) is never resent, and
// a card whose send was ambiguous has no message to look up, so calls on it do nothing.
//
// Besides "call": "call perp" / "call 20 without event" (one leg of a two-leg card), "fade" (the
// card's other side), "fold" (close an open basket), the boards ("bags", "board", "all talk",
// "rivalries", "recap", "bets", "receipts", every number from group-state.ts), and loser-pays wagers
// (a wager line read back, locked by both parties' 👍). Commands never reach the belief reader, and
// "bluff board" or "@bluff bags" is the command itself. A take its author walks back in the same
// window ("lmao jk") that the reader then drops has its uncalled card withdrawn: no call lands on it.
// An unthreaded call or fade after a take that got no card is answered, never put on an older card.
// A bare amount ("200", "$7.50") is a call only in reply to a card or to Bluff's "how much?" line on
// it; loose right after a card it gets a hint, and it never buys. A take's author who isn't set up is sent to setup
// right after their card, once a day per group, so their first call goes through.
import { randomUUID } from "node:crypto";
import {
  config, decideOffer, dropLeg, eventBlock, fadeBasket, minimumOf, resolveInstrument, retrieveMarkets, sizeBasket,
} from "../basket/index.ts";
import type { Basket, Belief, OfferDecision } from "../basket/index.ts";
import { closeRef } from "../execution/close.ts";
import type { ExecutionStorage } from "../execution/storage.ts";
import { isWagerCancel, isWagerConfirm, parseWager, wagerCancelledLine, wagerAskDateLine, wagerListLine, wagerLockedLine,
  wagerReadbackLine, wagerWaitingLine } from "../loser-pays/index.ts";
import type { LoserPaysStorage, LoserPaysWager, WagerConfirmation } from "../loser-pays/index.ts";
import type { ReceiptService } from "../receipts/index.ts";
import type { ChatWindow } from "../reader/types.ts";
import {
  formatAllTalk, formatLeaderboard, formatPortfolio, formatRivalries, formatRivalryAnnouncement, horizonDeadline,
} from "../social/index.ts";
import type { SocialStorage } from "../social/index.ts";
import type { MemberRecord } from "../bills/types.ts";
import { basketSubject } from "../tracking/voice.ts";
import { ChatIdentities } from "../wallets/identities.ts";
import type { MemberWallet, WalletStorage } from "../wallets/storage.ts";
import { Cadence } from "./cadence.ts";
import type { CatalogProvider, PreparedOffer, ReadMarkets } from "./catalog.ts";
import {
  commandText, isCommand, isThumbsUp, parseAmount, parseCall, parseCallMe, parseCallOption, parseFade, parseFold,
  parseSocialCommand,
} from "./commands.ts";
import type { Call, SocialCommand } from "./commands.ts";
import { botConfig } from "./config.ts";
import type { Bought, CloseOutcome, Executor, ExecutorOutcome } from "./executor.ts";
import { knownResolutions, readGroupState, readOpenPositions } from "./group-state.ts";
import type { CallOutcome, ChatMembers, UnfinishedCall } from "./members.ts";
import { Pacing } from "./pacing.ts";
import type { Line } from "./pacing.ts";
import { noBills } from "./bills.ts";
import type { BillContext, BillHandler } from "./bills.ts";
import { isFadeOffer, isVariant, parentOffer, variantId } from "./storage.ts";
import type { Ask, BotStorage, Card } from "./storage.ts";
import { ChatSendError, handleFallback } from "./transport.ts";
import type { ChatTransport, InboundEvent, InboundMessage, InboundReaction, InboundStart, SendOptions } from "./transport.ts";
import {
  belowMinimumLine, boughtLine, boughtSpend, dareLine, foldLine, hintLine, howMuchLine, lines, noLegLine, nudgeLines,
  offerCard, outcomeLine, receiptsLine, stockLine, textCard,
} from "./voice.ts";
import type { SetupLines } from "./voice.ts";

export interface LoopDeps {
  transport: ChatTransport;
  storage: BotStorage;
  members: ChatMembers;
  identities: ChatIdentities;
  wallets: Pick<WalletStorage, "member" | "recordConfirmation">;
  executor: Executor;
  bills?: BillHandler;
  catalog: CatalogProvider;
  readBeliefs: (window: ChatWindow, now: number) => Promise<Belief[]>;
  readMarkets: ReadMarkets;
  /** `${BLUFF_PUBLIC_URL}/setup`, or undefined when BLUFF_PUBLIC_URL isn't set. An iMessage phone gets
   * it plain in the group. Any other identity gets it with a one-time token (`?t=…`) only privately:
   * see sendSetup. */
  setupUrl?: string;
  logger: Pick<Console, "info" | "warn">;
  random?: () => number;
  /** Stamps each new belief's receipt: committed here at once, on Solana when receipts are live. */
  receipts?: Pick<ReceiptService, "stamp" | "byGroup">;
  /** The social game's tables: logged beliefs, fades and roasts. Without it there's no fade. */
  social?: SocialStorage;
  /** Loser-pays wagers. Without it a wager line is just chat. */
  loserPays?: LoserPaysStorage;
  /** Live positions, for the boards and folds; paper ones are read from the database. */
  execution?: Pick<ExecutionStorage, "openPositions" | "run" | "steps" | "closedPositions">;
  /** BLUFF_PUBLIC_URL, for the board's and the receipts' links. */
  publicUrl?: string;
  /** A group's board key (groupShareToken), carried on its board link as `?k=`: the board is a 404 without it. */
  shareToken?: (groupId: string) => string;
  /** The demo sandbox: every read and every line at once, with no lull, delay or typing. Off in production. */
  instant?: boolean;
}

export function createChatLoop({
  transport, storage, members, identities, wallets, executor, bills = noBills, catalog, readBeliefs, readMarkets,
  setupUrl, logger, random = Math.random, receipts, social, loserPays, execution, publicUrl, shareToken, instant = false,
}: LoopDeps) {
  const { app } = transport;
  const pacing = new Pacing(transport, random, { instant });
  const boardLink = (url: string, groupId: string) =>
    `${url}/g/${encodeURIComponent(groupId)}${shareToken ? `?k=${encodeURIComponent(shareToken(groupId))}` : ""}`;
  const pendingStock = new Set<string>();
  /** Rivalry announcements this process posted, by group and message, to the card each is about. */
  const rivalryCards = new Map<string, Card>();
  /** Calls this process is running, by event, so a redelivery while one runs never resumes it. */
  const running = new Set<string>();
  /** Cards reserved and not yet sent, by offer, to their group: an unthreaded call waits for them. */
  const queuedCards = new Map<string, string>();
  const labels = [...catalog.prepareBelief ? [] : [botConfig.recordedPricesLabel], ...executor.label ? [executor.label] : []];
  const send = (groupId: string, text: string, options: SendOptions = {}): Line =>
    (signal) => transport.send(groupId, text, options, signal);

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

  /** Every reply about a call carries the executor's label ("paper mode. no real money moves."). */
  const callText = (text?: string) => [text, executor.label].filter(Boolean).join("\n");

  const cadence = new Cadence(async (groupId, readAt) => {
    const stored = storage.window(groupId, readAt);
    if (stored.messages.length === 0) return;
    // Names are resolved when read, so a name given later applies to the whole window. A member's
    // typed command ("fade 10", "board") is stored like any message but is never a take, so the reader
    // never sees it; a forwarded one is chatter like any forward.
    const { through: _through, typed, ...read } = stored;
    const window: ChatWindow & { messages: typeof stored.messages } = { ...read, messages: stored.messages.flatMap((message) =>
      typed.has(message.messageId) && isTypedCommand(groupId, message) ? []
        : [{ ...message, memberName: members.name(message.memberId, message.memberName) }]) };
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
    // Each belief's receipt, whether or not it gets a card. Never awaited: a stamp can take a while.
    for (const belief of newBeliefs) {
      void receipts?.stamp(belief).catch(() => logger.warn("belief receipt failed", { groupId, beliefId: belief.id }));
    }
    const positions = new Map(window.messages.map((message, index) => [message.messageId, index]));
    const sources = new Map(newBeliefs.flatMap((belief) => {
      const index = positions.get(belief.messageIds[0] ?? "");
      const source = index === undefined ? undefined : window.messages[index];
      return source === undefined || index === undefined ? [] : [[belief.id, { index, source }] as const];
    }));
    const currentCatalog = catalog.forTime(now);

    const prepared = new Map<string, PreparedOffer>();
    for (const belief of newBeliefs) {
      if (!sources.has(belief.id)) continue;
      if (belief.kind === "event"
        && eventBlock(belief, storage.history(belief.memberId), currentCatalog, now)) continue;
      try {
        if (catalog.prepareBelief) {
          prepared.set(belief.id, await catalog.prepareBelief(belief, readMarkets));
        } else if (belief.kind === "event") {
          const markets = retrieveMarkets(belief, currentCatalog.events, now);
          if (markets.length) {
            const relations = await readMarkets(belief, markets, now);
            prepared.set(belief.id, (history) => decideOffer(belief, history, currentCatalog, now, relations));
          }
        }
      } catch {
        logger.warn("market read failed", { groupId, beliefId: belief.id });
      }
      if (pacing.stopped) return;
    }

    // No awaits from here to the reservation, so history can't change between deciding and reserving.
    const decisionAt = catalog.prepareBelief ? Date.now() : now;
    const decided = new Map<string, OfferDecision>();
    const candidates = newBeliefs.flatMap((belief) => {
      const located = sources.get(belief.id);
      if (!located) return [];
      const decide = prepared.get(belief.id);
      if (catalog.prepareBelief && !decide) return [];
      const history = storage.history(belief.memberId);
      // Another take from them on this same ticker or topic (this read's included): they've said it before.
      const saidBefore = storage.hasPriorTake(belief);
      const decision = decide ? decide(history, decisionAt) : decideOffer(belief, history, currentCatalog, now);
      decided.set(belief.id, decision);
      if (decision.kind !== "offer") return [];

      const card = transport.cardFormat === "html" ? offerCard(decision.text, labels) : textCard(decision.text, labels);
      if (card === undefined) {
        logger.warn("offer card too long", { groupId, beliefId: belief.id });
        return [];
      }
      return [{ ...located, decision, card, saidBefore }];
    });
    candidates.sort((a, b) => b.index - a.index);
    logBeliefs(newBeliefs, decided, currentCatalog);

    const chosen = candidates[0];
    if (!chosen) return;
    const { source, decision, card, saidBefore } = chosen;
    // The reply quotes the take's words when they're only part of its message; a plain reply already shows a whole one.
    const { quote } = decision.basket.belief;
    const quoted = quote !== source.text && source.text.includes(quote) ? { quote } : {};
    const offerId = randomUUID();
    // Reserve synchronously so other groups see this offer while its messages are queued.
    storage.reserveOffer(offerId, decision.basket);
    queuedCards.set(offerId, groupId);
    const { topicId } = source;
    let cardAttempted = false;
    void pacing.enqueue(groupId, topicId, [
      ...[dareLine(source.messageId, saidBefore), ...decision.text.chatLines].map((line) => send(groupId, line, { topicId })),
      async (signal) => {
        cardAttempted = true;
        let posted: string;
        try {
          posted = await transport.send(groupId, card, {
            topicId, replyTo: source.messageId, html: transport.cardFormat === "html", ...quoted,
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
      },
    ], () => {
      queuedCards.delete(offerId);
      if (!cardAttempted) storage.releaseOffer(offerId);
      if (!pacing.stopped) logger.warn("offer send failed", { groupId, offerId });
    });
  }, (groupId) => logger.warn("belief read failed", { groupId }), { instant });

  /** Words that walk a take back. "still bullish on msft" or "sidelines" never do. */
  const retraction = /\b(?:jk|j\/k|kidding|joking|trolling|never\s*mind|nvm|take\s+that\s+(?:back|off)|scratch\s+that|cancel\s+that|retract|sarcasm|not\s+serious|just\s+playing|lol\s+no)\b/i;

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
    const walkBacks = messages.flatMap((message, index) => (retraction.test(message.text) ? [{ message, index }] : []));
    if (!walkBacks.length) return;
    const offers = new Map(storage.offersForGroup(groupId).map((offer) => [offer.id, offer]));
    const withdraw = (offerId: string, beliefId: string) => {
      if (!storage.withdrawOffer(offerId)) return;
      social?.removeSnapshot(beliefId);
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
  function logBeliefs(beliefs: readonly Belief[], decided: ReadonlyMap<string, OfferDecision>, at: ReturnType<CatalogProvider["forTime"]>): void {
    if (!social) return;
    for (const belief of beliefs) {
      const decision = decided.get(belief.id);
      const basket = decision?.kind === "offer" ? decision.basket : undefined;
      const instrument = belief.kind === "price" ? basket?.instrument ?? resolveInstrument(belief, at.instruments) : undefined;
      const mark = instrument ? at.perps.find((market) => market.symbol === instrument.symbol)?.mark ?? null : null;
      const event = basket?.legs.find((leg) => leg.kind === "event");
      const subject = basket && event && basket.legs.every((leg) => leg.kind === "event") ? basketSubject(basket) : undefined;
      const bet = subject && "bet" in subject ? subject.bet : undefined;
      try {
        if (belief.kind === "price" && event && bet !== undefined) {
          social.recordSnapshot({
            beliefId: belief.id, groupId: belief.groupId, memberId: belief.memberId, kind: "event", quote: belief.quote,
            symbol: null, direction: null, claim: bet, stance: event.outcome, marketId: event.marketId, entryMarkMicros: null,
            horizon: belief.horizon, at: belief.at, deadlineAt: horizonDeadline(belief.at, belief.horizon), called: false,
          });
          continue;
        }
        social.recordSnapshot({
          beliefId: belief.id, groupId: belief.groupId, memberId: belief.memberId, kind: belief.kind, quote: belief.quote,
          symbol: instrument?.symbol ?? null, direction: belief.kind === "price" ? belief.direction : null,
          claim: belief.kind === "event" ? belief.claim : null,
          // The side its card took on the market (a claim can be the market's NO), so its market's result scores it.
          stance: belief.kind === "event" ? event?.outcome ?? belief.stance : null,
          marketId: belief.kind === "event" ? event?.marketId ?? null : null,
          entryMarkMicros: mark !== null && mark > 0n ? mark : null, horizon: belief.horizon, at: belief.at,
          deadlineAt: horizonDeadline(belief.at, belief.horizon), called: false,
        });
      } catch {
        logger.warn("belief log failed", { beliefId: belief.id });
      }
    }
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
   *     the link." One that has never texted Bluff's line can't be sent to: the group hears "text me
   *     first." instead, and the private send is never retried.
   * `say` is what the group hears: a call's lines (sendSetup), or the nudge's after a card (nudge).
   */
  async function setupTexts(
    groupId: string, topicId: number | undefined, replyTo: string, handle: string, say: SetupLines,
  ): Promise<(readonly [string, SendOptions])[]> {
    const line = [say.setup, { replyTo, topicId }] as const;
    if (!setupUrl) return [line];
    if (ChatIdentities.isMember(app, handle)) return [line, [setupUrl, { link: true, topicId }]];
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
      // The read already resolved the name (members.name).
      const texts = await setupTexts(groupId, topicId, cardId, author.memberId, nudgeLines(author.memberName));
      if (texts.length) void answer(groupId, topicId, texts).catch(() => {
        if (!pacing.stopped) logger.warn("setup nudge failed", { groupId });
      });
    } catch {
      if (!pacing.stopped) logger.warn("setup nudge failed", { groupId });
    }
  }

  /**
   * The wallet Bluff calls from for a chat identity: its bound member's, with Bluff's signer active. Undefined means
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

  function billContext(event: InboundMessage | InboundReaction): BillContext {
    const group = members.list(event.groupId);
    const found = new Map<string, MemberWallet>();
    for (const { handle } of group) {
      const member = identities.member(app, handle);
      const wallet = member === undefined ? undefined : wallets.member(member);
      if (wallet) found.set(handle, wallet);
    }
    const topicId = event.kind === "message" ? event.topicId : undefined;
    return {
      app,
      event,
      members: group,
      wallets: found,
      label: executor.label,
      reply: (messageId, text) => answer(event.groupId, undefined, [[text, { replyTo: messageId }]]),
      post: (text) => answer(event.groupId, topicId, [[text, { topicId }]]),
      react: (messageId, emoji) => transport.react(event.groupId, messageId, emoji).catch(() => {}),
      setup: (messageId) => sendSetup(event.groupId, topicId, messageId, event.handle),
      // Confirmations are under the member's phone handle; an identity with no member has no wallet.
      recordShare: ({ reference, revision, amountMicros }) => {
        const handle = identities.member(app, event.handle);
        if (handle === undefined) return undefined;
        return wallets.recordConfirmation({
          handle, kind: "share", ref: `${reference}#${revision}`, amountMicros, eventId: event.eventId, at: Date.now(),
        }).id;
      },
      payShare: async ({ reference, revision, amountMicros, confirmationId, resumed }) => {
        const handle = identities.member(app, event.handle);
        // The binding went (a changed phone) after the claim: nothing was sent, unless a stop hides it.
        if (handle === undefined) return { kind: resumed ? "ambiguous" : "failed" };
        return executor.payShare({
          groupId: event.groupId, reference, revision, handle, amountMicros, confirmationId, resumed,
        }).catch((): ExecutorOutcome => ({ kind: "ambiguous" }));
      },
    };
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
    if (stale === "gone" && !named) return true;
    members.refuseCall(event.eventId, card.offerId, event.handle, "expired", now);
    say(stale === "gone" ? lines.gone : lines.noCard);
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
   * already in, a sane amount, a wallet with Bluff's signer, not paused, an amount (a plain "call" or a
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
    if (keep && !offered.legs.some((leg) => leg.kind === keep)) return refuse("failed", noLegLine(keep));
    // A card has at most a perp and an event: keeping one drops the other.
    const dropped = keep && offered.legs.length > 1 ? offered.legs.findIndex((leg) => leg.kind !== keep) : -1;
    const basket: Basket = dropped >= 0 ? dropLeg(offered, dropped) : offered;
    const wallet = activeWallet(event.handle);
    if (member === undefined || !wallet) {
      members.refuseCall(eventId, card.offerId, caller, "no_wallet", now);
      return void sendSetup(groupId, topicId, replyTo, event.handle, true);
    }
    if (wallet.paused) return refuse("paused", lines.paused);
    if (call.kind === "plain") return askHowMuch(event, { card, verb: "call", keep }, caller, now, minimumOf(basket));
    const { amountMicros } = call;
    const sized = sizeBasket(basket, amountMicros);
    if (sized.kind === "below_minimum") return refuse("below_minimum", belowMinimumLine(amountMicros, sized.minimumMicros));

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
    const faded = fadeBasket(offered, catalog.forTime(now), now);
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
      return {
        card,
        text: formatRivalryAnnouncement(
          members.name(rival, handleFallback(rival)), members.name(member, handleFallback(member)),
          "ticker" in subject ? subject.ticker : subject.bet, bought ? boughtSpend(bought) : stakeMicros,
        ),
      };
    });
  }

  /** Posts a rivalry announcement: a wager in reply to its message is on the card it's about. */
  function announceRivalry(groupId: string, text: string, options: SendOptions, card: Card): void {
    void answer(groupId, options.topicId, [[text, options]]).then((posted) => {
      if (posted) rivalryCards.set(`${groupId}\u0000${posted}`, card);
    }, () => {
      if (!pacing.stopped) logger.warn("reply failed", { groupId });
    });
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
    const line = callText(howMuchLine(ask.verb, minimumMicros, ask.keep));
    void answer(groupId, topicId, [[line, { replyTo: messageId, topicId }]])
      .then((posted) => storage.recordAsk(groupId, posted, ask, Date.now()))
      .catch(() => {
        if (!pacing.stopped) logger.warn("reply failed", { groupId });
      });
  }

  /** The card a loose amount may be about: the one an unthreaded call would be on, posted at most hintWindowMs before it. */
  function hintCard(groupId: string, message: { messageId: string; at: number }): Card | undefined {
    const card = storage.newestCard(app, groupId, message);
    return card?.postedAt !== undefined && message.at - card.postedAt <= botConfig.call.hintWindowMs ? card : undefined;
  }

  /**
   * Whether a member's typed message stays out of the reader: a command, or a bare amount that may be about a card (a
   * reply to the card or to its how-much line, or one hintCard finds). Read from what's stored, so a restart agrees.
   */
  function isTypedCommand(groupId: string, message: { messageId: string; text: string; at: number; replyTo?: string }): boolean {
    if (isCommand(message.text)) return true;
    if (!parseAmount(commandText(message.text))) return false;
    const { replyTo } = message;
    return (replyTo !== undefined && Boolean(storage.card(groupId, replyTo) ?? storage.ask(groupId, replyTo)))
      || hintCard(groupId, message) !== undefined;
  }

  /**
   * A bare amount ("200", "$7.50", "200$"). In reply to a card it's "call 200" on that card, by whoever sent it; in reply
   * to Bluff's "how much?" line it's the call that line asked about. Loose (or in reply to another of Bluff's lines)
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
    rivalry?: (bought: Bought | undefined) => { text: string; card: Card } | undefined,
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
        return announceRivalry(event.groupId, callText(`${bought}\n${announcement.text}`), { replyTo, topicId }, announcement.card);
      }
      say(...bought ? [bought] : said ?? []);
      if (announcement) announceRivalry(event.groupId, announcement.text, { topicId }, announcement.card);
      return;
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
        || position.legs.some((leg) => leg.kind === "perp" && leg.symbol.toLowerCase() === ticker))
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
      groupId, offerId, confirmationId, openConfirmationId, handle, markPrices, eventPrices,
    }).catch((): CloseOutcome => ({ kind: "ambiguous" })).finally(() => running.delete(eventId));
    members.finishCall(eventId, outcome.kind === "nothing_open" ? "failed" : outcome.kind);
    const said = outcome.lines ?? [];
    if (outcome.kind === "done") {
      await transport.react(groupId, replyTo, "👀").catch(() => {});
      const subject = basketSubject(basket);
      return say(foldLine("ticker" in subject ? subject.ticker : undefined, outcome.realizedPnlMicros ?? 0n), ...said);
    }
    if (outcome.kind === "nothing_open") return say(lines.nothingToFold);
    say(...said, outcome.kind === "failed" ? lines.foldFailed : lines.foldUnsure);
  }

  /** Bluff's record of the group's members by chat handle, as loser pays names them. */
  function memberRecords(groupId: string): Map<string, MemberRecord> {
    return new Map(members.list(groupId).map(({ handle, name }) => [handle, { handle, name }]));
  }

  /** "bags", "board", "all talk", …: answered from the group's state, every number from code. */
  function answerCommand(event: InboundMessage, command: SocialCommand): void {
    const { groupId, topicId } = event;
    const now = Date.now();
    const state = readGroupState({
      db: storage.db, groupId, members, catalog: catalog.forTime(now), now, execution, social, receipts, loserPays, identities,
    });
    const nameOf = (handle: string) => members.name(handle, handleFallback(handle));
    let text: string;
    switch (command) {
      case "bags": {
        const member = identities.member(app, event.handle) ?? event.handle;
        const mine = state.trades.filter((trade) => trade.handle === member);
        text = callText(formatPortfolio(members.name(event.handle, event.fallbackName),
          mine.filter((trade) => !trade.closed), mine.filter((trade) => trade.closed)));
        break;
      }
      case "board":
        text = [formatLeaderboard(state.leaderboard), ...publicUrl ? [boardLink(publicUrl, groupId)] : []].join("\n");
        break;
      case "all_talk": text = formatAllTalk(state.allTalk); break;
      case "rivalries": text = formatRivalries(state.rivalries); break;
      case "recap": text = state.recap.text; break;
      case "wagers": text = wagerListLine(state.wagers, memberRecords(groupId)); break;
      case "receipts": text = receiptsLine(state.receipts, nameOf, publicUrl); break;
    }
    post(groupId, [[text, { replyTo: event.messageId, topicId }]]);
  }

  const wagerLine = /\bif\b.*\b(?:buys?|pays?)\b|\bloser\s+(?:buys?|pays?)\b/i;
  const confirmedLine = (confirmed: WagerConfirmation, records: ReadonlyMap<string, MemberRecord>) =>
    confirmed.wager.status === "active" ? wagerLockedLine(confirmed.wager) : wagerWaitingLine(confirmed.wager, records);

  const loserLine = /\bloser\s+(?:buys?|pays?)\b/i;
  /** How recent a lone card must be for an unthreaded "loser pays …" to be on it. */
  const loneCardMs = 10 * 60_000;

  /**
   * The card a wager line is on: the card replied to, or the take it was threaded under, or a rivalry
   * announcement about it. A "loser pays …" that names no card is on the group's one card posted in
   * the last ten minutes, when there's exactly one.
   */
  function wagerCard(event: InboundMessage): Card | undefined {
    const { groupId, replyTo } = event;
    if (replyTo !== undefined) {
      const card = storage.card(groupId, replyTo) ?? storage.cardForReply(app, groupId, replyTo, event)
        ?? rivalryCards.get(`${groupId}\u0000${replyTo}`);
      if (card) return card;
    }
    if (!loserLine.test(event.text)) return undefined;
    const recent = storage.cardsPostedSince(groupId, Date.now() - loneCardMs);
    return recent.length === 1 ? recent[0] : undefined;
  }

  /**
   * A loser-pays line: a reply confirming or calling off a wager's readback, or a new wager, read by
   * code (parseWager) and read back for both parties to 👍. True when the message was one.
   */
  async function wagerMessage(event: InboundMessage, fresh: boolean): Promise<boolean> {
    if (!loserPays || !event.original || !fresh) return false;
    const { groupId, topicId } = event;
    const scope = { app, groupId };
    const now = Date.now();
    const records = memberRecords(groupId);
    const readback = event.replyTo === undefined ? undefined : loserPays.byReadback(scope, event.replyTo);
    if (readback && event.replyTo !== undefined && isWagerConfirm(event.text)) {
      const confirmed = loserPays.confirm(scope, { kind: "reply", memberId: event.handle, replyTo: event.replyTo, text: event.text }, now);
      if (confirmed?.changed) post(groupId, [[confirmedLine(confirmed, records), { replyTo: readback.readbackMessageId ?? event.messageId, topicId }]]);
      return true;
    }
    if (readback && isWagerCancel(event.text)) {
      if (loserPays.cancel(readback.id, now, "withdrawn", event.handle)) {
        post(groupId, [[wagerCancelledLine(), { replyTo: event.messageId, topicId }]]);
      }
      return true;
    }
    if (!wagerLine.test(event.text)) return false;
    const card = wagerCard(event);
    const basket = card && storage.basket(card.offerId);
    const parsed = parseWager(event.text, {
      catalog: catalog.forTime(now), members: records, proposerHandle: event.handle, now,
      card: card && basket ? { messageId: card.messageId, believerHandle: basket.belief.memberId, legs: basket.legs } : undefined,
    });
    if ("refusal" in parsed) {
      if (parsed.refusal !== "no_deadline" || !card) return false;
      post(groupId, [[wagerAskDateLine(), { replyTo: event.messageId, topicId }]]);
      return true;
    }
    let wager: LoserPaysWager;
    try {
      wager = loserPays.create(parsed.proposal, {
        id: randomUUID(), app, groupId, proposerHandle: event.handle, sourceMessageId: event.messageId,
      }, now);
    } catch {
      return false;
    }
    try {
      const posted = await answer(groupId, topicId, [[wagerReadbackLine(wager, records), { replyTo: event.messageId, topicId }]]);
      loserPays.setReadback(wager.id, posted, Date.now());
    } catch {
      if (!pacing.stopped) logger.warn("wager readback failed", { groupId });
    }
    return true;
  }

  /** A 👍 on a wager's readback confirms it for that party. True when it was on one. */
  function wagerReaction(event: InboundReaction): boolean {
    if (!loserPays || !event.added || !isThumbsUp(event.emoji)) return false;
    const scope = { app, groupId: event.groupId };
    if (!loserPays.byReadback(scope, event.messageId)) return false;
    const confirmed = loserPays.confirm(scope, {
      kind: "tapback", memberId: event.handle, messageId: event.messageId, reaction: "custom", emoji: event.emoji,
    }, Date.now());
    if (confirmed?.changed) post(event.groupId, [[confirmedLine(confirmed, memberRecords(event.groupId)), { replyTo: event.messageId }]]);
    return true;
  }

  async function message(event: InboundMessage): Promise<void> {
    const { groupId, handle, replyTo } = event;
    const now = Date.now();
    // Only the member's own typed words are commands; a forward or a photo caption is chatter.
    // "bluff board" and "@bluff bags" are the command after Bluff's name.
    const words = event.original ? commandText(event.directed ? event.directedText : event.text) : "";
    const call = parseCall(words);
    const callOption = call ? undefined : parseCallOption(words);
    const fade = social ? parseFade(words) : undefined;
    const folding = executor.closeBasket ? parseFold(words) : undefined;
    const command = parseSocialCommand(words);
    const callMe = parseCallMe(words);
    const amount = parseAmount(words);
    const recent = event.at >= now - botConfig.read.windowMs;
    // A command is never a belief: "board" and "fade 20" stay out of the reader, and so does an amount on a card.
    const forReader = recent && !call && !callOption && !fade && !folding && !command && !callMe
      && !(amount && isTypedCommand(groupId, { ...event, text: words }));
    const fresh = event.text !== "" && event.at >= now - botConfig.retentionMs && storage.addMessage(groupId, {
      messageId: event.messageId, memberId: handle, memberName: event.fallbackName, text: event.text, at: event.at,
      replyTo: event.replyTo, topicId: event.topicId, original: event.original,
    }, forReader ? app : undefined);
    if (fresh && forReader) cadence.message(groupId);

    if (await wagerMessage(event, fresh)) return;
    if (await bills.handle(billContext(event))) return;

    if (callMe) {
      members.setName(handle, callMe, now);
      if (fresh) await transport.react(groupId, event.messageId, "👍").catch(() => {});
      return;
    }
    // A reply to Bluff's "how much?" line is on the card it asked about.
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
    if (amount) return bareAmount(event, amount, fresh && recent);

    if (!fresh || !recent || !event.directed || pendingStock.has(groupId)) return;
    const line = stockLine(event.directedText);
    if (line === undefined) return;
    pendingStock.add(groupId);
    void pacing.enqueue(groupId, event.topicId, [send(groupId, line, { replyTo: event.messageId, topicId: event.topicId })], () => {
      if (!pacing.stopped) logger.warn("stock reply failed", { groupId, messageId: event.messageId });
    }).finally(() => pendingStock.delete(groupId));
  }

  async function reaction(event: InboundReaction): Promise<void> {
    if (wagerReaction(event)) return;
    if (await bills.handle(billContext(event))) return;
    if (!event.added || !isThumbsUp(event.emoji)) return;
    await takeCall(event, { kind: "plain" }, () => storage.card(event.groupId, event.messageId), true);
  }

  if (!catalog.prepareBelief) logger.info(botConfig.recordedPricesLog);
  const sweep = () => storage.sweep(Date.now());
  sweep();
  // Reads the process stopped before: their messages are stored, so no take is lost.
  for (const groupId of storage.unreadGroups(app, Date.now())) {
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
      members.see(event.groupId, event.handle, event.fallbackName, Date.now());
      if (event.kind === "message") await message(event);
      else await reaction(event);
    },

    /**
     * Posts a line Bluff starts itself (a tracking update) as a reply to `replyTo`, paced like a card.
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
     * Posts a line Bluff starts itself in the group (a roast, a wager's outcome), paced, as a reply to
     * `replyTo` when given. Resolves to the posted message's ID, or undefined when it wasn't posted.
     */
    async announce(groupId: string, text: string, replyTo?: string): Promise<string | undefined> {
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
