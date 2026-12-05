// Bluff's chat loop, the same on every chat app: read the group, offer a card, take calls. The transport (Telegram or iMessage through messages.dev) only moves messages.
//
// What survives a restart: stored messages (a group with any newer than its last read is read again
// on start), each card and when it was posted, and each call. A call's claim and its confirmation are
// recorded together, and a call redelivered after a crash is finished under that confirmation.
// What doesn't, and fails closed: a queued line (a reply or a card not yet sent) is never resent, and
// a card whose send was ambiguous has no message to look up, so calls on it do nothing.
//
// Takes are read on a lull, a whole window at a time, and the newest that gets a basket gets a card. "bluff that",
// "price this", "bet on that" or "@bluff <take>" skips the lull: the take it names is read and priced at once, and
// always answered (priceNow). One message saying several things gets one thesis card (sources/intake.ts).
//
// Besides "call": "call perp" / "call 20 without event" / "drop event" (one kind of a card's legs), "fade" (the
// card's other side), "fold" (close an open basket), the boards ("bags", "board", "all talk",
// "rivalries", "recap", "receipts", every number from group-state.ts) and "dashboard" (the web link). Commands never
// reach the belief reader, and "bluff board" or "@bluff bags" is the command itself. A take its author walks back in the same
// window ("lmao jk") that the reader then drops has its uncalled card withdrawn: no call lands on it.
// An unthreaded call or fade after a take that got no card is answered, never put on an older card.
// A bare amount ("200", "$7.50") is a call only in reply to a card or to Bluff's "how much?" line on
// it; loose right after a card it gets a hint, and it never buys. A take's author who isn't set up is sent to setup
// right after their card, once a day per group, so their first call goes through.
import { randomUUID } from "node:crypto";
import {
  config, fadeBasket, keepOnly, minimumOf, resolveInstrument, sizeBasket,
} from "../basket/index.ts";
import type { Basket, Belief, EventLeg, OfferDecision, OfferText } from "../basket/index.ts";
import { closeRef } from "../execution/close.ts";
import type { ExecutionStorage } from "../execution/storage.ts";
import type { ReceiptService } from "../receipts/index.ts";
import type { ChatWindow } from "../reader/types.ts";
import {
  formatAllTalk, formatLeaderboard, formatPortfolio, formatRivalries, formatRivalryAnnouncement, horizonDeadline,
} from "../social/index.ts";
import type { SocialStorage } from "../social/index.ts";
import {
  computeStandings, formatStandingsBoard, formatStandingsRecap, forecastStore, oneStoredLoss,
} from "../tracking/standings.ts";
import type { ForecastStore, FrozenForecast, StandingsRow } from "../tracking/standings.ts";
import { basketSubject } from "../tracking/voice.ts";
import { ChatIdentities } from "../wallets/identities.ts";
import type { MemberWallet, WalletStorage } from "../wallets/storage.ts";
import { Cadence } from "./cadence.ts";
import type { CatalogProvider, ReadMarkets } from "./catalog.ts";
import { decideTakes, prepareOffers } from "../sources/intake.ts";
import type { OfferDeps } from "../sources/intake.ts";
import type { TakeOffer } from "../sources/types.ts";
import {
  commandText, isCommand, isExplicitPriceTrigger, isThumbsUp, parseAmount, parseCall, parseCallMe, parseCallOption,
  parseFade, parseFold, parseLookup, parseSocialCommand, parseTrigger,
} from "./commands.ts";
import type { Call, LookupQuery, SocialCommand } from "./commands.ts";
import { botConfig } from "./config.ts";
import type { Bought, CloseOutcome, Executor, ExecutorOutcome } from "./executor.ts";
import { knownResolutions, readGroupState, readOpenPositions } from "./group-state.ts";
import { formatLookupReply, sanitizeCatalyst, snapshotForSubject } from "./lookup.ts";
import type { CatalystLookup } from "./lookup.ts";
import type { CallOutcome, ChatMembers, UnfinishedCall } from "./members.ts";
import { Pacing } from "./pacing.ts";
import type { Line } from "./pacing.ts";
import { isFadeOffer, isVariant, parentOffer, variantId } from "./storage.ts";
import type { Ask, BotStorage, Card, GroupMessage } from "./storage.ts";
import { ChatSendError } from "./transport.ts";
import type { ChatTransport, InboundEvent, InboundMessage, InboundReaction, InboundStart, SendOptions } from "./transport.ts";
import {
  belowMinimumLine, boughtLine, boughtSpend, dareLine, foldLine, hintLine, howMuchLine, lines, noLegLine, noOfferLine,
  nudgeLines, offerCard, outcomeLine, receiptsLine, stockLine, textCard,
} from "./voice.ts";
import type { SetupLines } from "./voice.ts";

/** Messages before a triggered take ("bluff that") that the reader sees with it. */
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
  /** `${BLUFF_PUBLIC_URL}/setup`, or undefined when BLUFF_PUBLIC_URL isn't set. An iMessage phone gets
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
  /** The frozen-call tables; read from `social` when not given. */
  forecasts?: ForecastStore;
  /**
   * Which conversations freeze a matched event call for grading: Telegram, or the demo's own (simulated)
   * chat. Undefined leaves beliefs as receipts only, as iMessage has always been.
   */
  forecastScope?: "telegram" | "demo";
  /** Live positions, for the boards and folds; paper ones are read from the database. */
  execution?: Pick<ExecutionStorage, "openPositions" | "run" | "steps" | "closedPositions">;
  /** BLUFF_PUBLIC_URL, for the board's and the receipts' links. */
  publicUrl?: string;
  /** A group's board key (groupShareToken), carried on its board link as `?k=`: the board is a 404 without it. */
  shareToken?: (groupId: string) => string;
  /** Optional neutral catalyst lookup (e.g. web search) for "@bluff why is X dumping?" asks. */
  lookupCatalyst?: CatalystLookup;
  /** The demo sandbox: every read and every line at once, with no lull, delay or typing. Off in production. */
  instant?: boolean;
}

export function createChatLoop({
  transport, storage, members, identities, wallets, executor, catalog, readBeliefs, readMarkets,
  setupUrl, logger, random = Math.random, receipts, social, forecasts, forecastScope, execution, publicUrl, shareToken,
  lookupCatalyst, instant = false,
}: LoopDeps) {
  const { app } = transport;
  const pacing = new Pacing(transport, random, { instant });
  const frozen = forecastScope === undefined ? undefined : forecastStore(forecasts ?? social);
  const freezesHere = frozen !== undefined && (forecastScope === "demo" || transport.app === "telegram");
  const boardLink = (url: string, groupId: string) =>
    `${url}/g/${encodeURIComponent(groupId)}${shareToken ? `?k=${encodeURIComponent(shareToken(groupId))}` : ""}`;
  const pendingStock = new Set<string>();
  /** Calls this process is running, by event, so a redelivery while one runs never resumes it. */
  const running = new Set<string>();
  /** Cards reserved and not yet sent, by offer, to their group: an unthreaded call waits for them. */
  const queuedCards = new Map<string, string>();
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

  const offerDeps: OfferDeps = {
    catalog, readMarkets, history: (memberId) => storage.history(memberId), warn: (text, context) => logger.warn(text, context),
  };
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
      // Another take from them on this same ticker or topic (this read's included): they've said it before.
      const saidBefore = storage.hasPriorTake(primary);
      const card = cardOf(offer.text);
      if (card === undefined) {
        logger.warn("offer card too long", { groupId, beliefId: primary.id });
        return [];
      }
      return [{ ...source, offer, card, saidBefore }];
    });
    candidates.sort((a, b) => b.index - a.index);
    const locked = logBeliefs(newBeliefs, decided, catalog.forTime(now));
    if (freezesHere) stampBeliefs(newBeliefs, locked);

    const chosen = candidates[0];
    if (chosen) postOffer(groupId, chosen.source, chosen.offer, chosen.card, chosen.saidBefore, false);
  }, (groupId) => logger.warn("belief read failed", { groupId }), { instant });

  /**
   * Reserves an offer and posts it: the dare, the chat line, then the card as a reply to the take (and the take's
   * author sent to setup after it, once a day). Synchronous up to the reservation, so a caller that decided the offer
   * without awaiting reserves it on the history it was decided on. `prompt` for an offer a member asked for.
   */
  function postOffer(
    groupId: string, source: GroupMessage & { memberName: string }, offer: TakeOffer, card: string, saidBefore: boolean,
    prompt: boolean,
  ): void {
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
      ...[dareLine(source.messageId, saidBefore), ...offer.text.chatLines].map((line) => send(groupId, line, { topicId })),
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
    }, { prompt });
  }

  /**
   * "bluff that", "price this", "@bluff …": the take read and priced now, not on the next lull. The take is the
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
      messageId: event.messageId, memberId: event.handle, memberName: nameOf(event.handle), text: take, at: event.at,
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
    postOffer(groupId, target, offer, card, storage.hasPriorTake(offer.basket.belief), true);
  }

  /**
   * Neutral factual lookup ("@bluff why is nvda dumping?", "@bluff nvda price"): every price and odd comes from
   * `catalog`; an optional neutral catalyst search adds one factual sentence. Never gives opinions or creates a card.
   */
  async function lookupNow(event: InboundMessage, query: LookupQuery): Promise<void> {
    const { groupId, topicId } = event;
    const now = Date.now();
    const snapshot = snapshotForSubject(query.subject, catalog.forTime(now), now);
    let catalyst: string | null = null;
    if (query.kind === "catalyst" && lookupCatalyst) {
      try {
        catalyst = sanitizeCatalyst(await lookupCatalyst(query, now));
      } catch {
        logger.warn("catalyst lookup failed", { groupId, subject: query.subject });
      }
    }
    if (pacing.stopped) return;
    const replyLines = formatLookupReply(query, snapshot, catalyst);
    post(groupId, replyLines.map((text, index) => [text, index === 0 ? { replyTo: event.messageId, topicId } : { topicId }] as const));
  }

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
      // The read already resolved the name (members.names).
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
    const stored = (state as typeof state & { standings?: readonly StandingsRow[] }).standings;
    const standings = receiptsBoard ? stored ?? computeStandings(verdicts, state.members) : [];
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
    // "bluff board" and "@bluff bags" are the command after Bluff's name.
    const words = event.original ? commandText(event.directed ? event.directedText : event.text) : "";
    const call = parseCall(words);
    const callOption = call ? undefined : parseCallOption(words);
    const fade = social ? parseFade(words) : undefined;
    const folding = executor.closeBasket ? parseFold(words) : undefined;
    const command = parseSocialCommand(words);
    const callMe = parseCallMe(words);
    const amount = parseAmount(words);
    // "bluff that" or "@bluff …" (Telegram takes its own @mention out of directedText, so what's left was said to Bluff).
    const said = event.directed ? event.directedText : event.text;
    const mentioned = event.directed && said !== event.text;
    const trigger = !event.original || call || callOption || fade || folding || command || callMe || amount ? undefined
      : parseTrigger(said) ?? (mentioned ? { take: said.trim() } : undefined);
    const stockTarget = trigger?.take || event.directedText;
    const isStock = event.directed && stockLine(stockTarget) !== undefined;
    // Neutral factual lookups ("@bluff why is nvda dumping?", "@bluff nvda price") run only when Bluff is directly
    // addressed, never on explicit pricing triggers ("bluff that") and never ahead of deadpan opinion refusals.
    const lookup = !event.original || !event.directed || isExplicitPriceTrigger(said) || isStock
      || call || callOption || fade || folding || command || callMe || amount
      ? undefined
      : parseLookup(trigger ? trigger.take : words);
    const recent = event.at >= now - botConfig.read.windowMs;
    // A command is never a belief: "board" and "fade 20" stay out of the reader, and so does an amount on a card. A
    // trigger or directed lookup is handled on its own, now.
    const forReader = recent && !call && !callOption && !fade && !folding && !command && !callMe && !trigger && !lookup
      && !(amount && isTypedCommand(groupId, { ...event, text: words }));
    const fresh = event.text !== "" && event.at >= now - botConfig.retentionMs && storage.addMessage(groupId, {
      messageId: event.messageId, memberId: handle, memberName: event.fallbackName, text: event.text, at: event.at,
      replyTo: event.replyTo, topicId: event.topicId, original: event.original,
    }, forReader ? app : undefined);
    if (fresh && forReader) cadence.message(groupId);


    if (callMe) {
      members.setName(app, handle, callMe, now);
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
    if (lookup) {
      if (fresh && recent) await lookupNow(event, lookup);
      return;
    }
    // "@bluff are you a bot" or "@bluff is nvda bullish or bearish?" is a stock line, never a take.
    if (trigger && !(trigger.take && stockLine(trigger.take) !== undefined)) {
      if (fresh && recent) await priceNow(event, trigger.take);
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
     * Posts a line the tracker's outbox owns, preserving the source's thread. Unlike `announce`, a
     * failure throws its typed ChatSendError, so the outbox can retry only a send proved not to post.
     */
    async deliver(groupId: string, text: string, options: { replyTo?: string; topicId?: number } = {}): Promise<string> {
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
     * Posts a line Bluff starts itself in the group (a roast), paced, as a reply to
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
