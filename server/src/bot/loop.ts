// Bluff's chat loop, the same on every chat app: read the group, offer a card, take calls, and hand
// split events to the split flow. The transport (Telegram or iMessage through messages.dev) only moves messages.
//
// What survives a restart: stored messages (a group with any newer than its last read is read again
// on start), each card and when it was posted, and each call. A call's claim and its confirmation are
// recorded together, and a call redelivered after a crash is finished under that confirmation.
// What doesn't, and fails closed: a queued line (a reply or a card not yet sent) is never resent, and
// a card whose send was ambiguous has no message to look up, so calls on it do nothing.
import { randomUUID } from "node:crypto";
import { config, decideOffer, eventBlock, retrieveMarkets, sizeBasket } from "../basket/index.ts";
import type { Belief } from "../basket/index.ts";
import type { ChatWindow } from "../reader/types.ts";
import { ChatIdentities } from "../wallets/identities.ts";
import type { MemberWallet, WalletStorage } from "../wallets/storage.ts";
import { Cadence } from "./cadence.ts";
import type { CatalogProvider, PreparedOffer, ReadMarkets } from "./catalog.ts";
import { isThumbsUp, parseCall, parseCallMe } from "./commands.ts";
import type { Call } from "./commands.ts";
import { botConfig } from "./config.ts";
import type { Executor, ExecutorOutcome } from "./executor.ts";
import type { CallOutcome, ChatMembers, UnfinishedCall } from "./members.ts";
import { Pacing } from "./pacing.ts";
import type { Line } from "./pacing.ts";
import { noSplits } from "./splits.ts";
import type { SplitContext, SplitHandler } from "./splits.ts";
import type { BotStorage, Card } from "./storage.ts";
import { ChatSendError } from "./transport.ts";
import type { ChatTransport, InboundEvent, InboundMessage, InboundReaction, InboundStart, SendOptions } from "./transport.ts";
import { belowMinimumLine, dareLine, lines, offerCard, outcomeLine, stockLine, textCard } from "./voice.ts";

export interface LoopDeps {
  transport: ChatTransport;
  storage: BotStorage;
  members: ChatMembers;
  identities: ChatIdentities;
  wallets: Pick<WalletStorage, "member" | "recordConfirmation">;
  executor: Executor;
  splits?: SplitHandler;
  catalog: CatalogProvider;
  readBeliefs: (window: ChatWindow, now: number) => Promise<Belief[]>;
  readMarkets: ReadMarkets;
  /** `${BLUFF_PUBLIC_URL}/setup`, or undefined when BLUFF_PUBLIC_URL isn't set. An iMessage phone gets
   * it plain in the group. Any other identity gets it with a one-time token (`?t=…`) only privately:
   * see sendSetup. */
  setupUrl?: string;
  logger: Pick<Console, "info" | "warn">;
  random?: () => number;
}

export function createChatLoop({
  transport, storage, members, identities, wallets, executor, splits = noSplits, catalog, readBeliefs, readMarkets,
  setupUrl, logger, random = Math.random,
}: LoopDeps) {
  const { app } = transport;
  const pacing = new Pacing(transport, random);
  const pendingStock = new Set<string>();
  /** Calls this process is running, by event, so a redelivery while one runs never resumes it. */
  const running = new Set<string>();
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
    // Names are resolved when read, so a name given later applies to the whole window.
    const window: typeof stored = { ...stored, messages: stored.messages.map((message) =>
      ({ ...message, memberName: members.name(message.memberId, message.memberName) })) };

    const beliefs = await readBeliefs(window, readAt);
    const now = Date.now();
    storage.recordRead(groupId, app, stored.through);
    // Re-reads are judged against beliefs stored by earlier reads, so two takes in this read can share a topic.
    const rereads = new Set(beliefs.filter((belief) => belief.kind === "event" && storage.isEventReread(belief)));
    const newBeliefs = beliefs.filter((belief) => !rereads.has(belief) && storage.addBelief(belief, now));
    if (pacing.stopped || newBeliefs.length === 0) return;
    const positions = new Map(window.messages.map((message, index) => [message.messageId, index]));
    const sources = new Map(newBeliefs.flatMap((belief) => {
      const index = positions.get(belief.messageIds[0] ?? "");
      const source = index === undefined ? undefined : window.messages[index];
      return source === undefined || index === undefined ? [] : [[belief.id, { index, source }] as const];
    }));
    const currentCatalog = catalog.forTime(now);
    const member = (belief: Belief) => ({ id: belief.memberId, name: sources.get(belief.id)?.source.memberName ?? "" });

    const prepared = new Map<string, PreparedOffer>();
    for (const belief of newBeliefs) {
      if (!sources.has(belief.id)) continue;
      if (belief.kind === "event"
        && eventBlock(belief, member(belief), storage.history(belief.memberId), currentCatalog, now)) continue;
      try {
        if (catalog.prepareBelief) {
          prepared.set(belief.id, await catalog.prepareBelief(belief, readMarkets));
        } else if (belief.kind === "event") {
          const markets = retrieveMarkets(belief, currentCatalog.events, now);
          if (markets.length) {
            const relations = await readMarkets(belief, markets, now);
            prepared.set(belief.id, (member, history) =>
              decideOffer(belief, member, history, currentCatalog, now, relations));
          }
        }
      } catch {
        logger.warn("market read failed", { groupId, beliefId: belief.id });
      }
      if (pacing.stopped) return;
    }

    // No awaits from here to the reservation, so history can't change between deciding and reserving.
    const decisionAt = catalog.prepareBelief ? Date.now() : now;
    const candidates = newBeliefs.flatMap((belief) => {
      const located = sources.get(belief.id);
      if (!located) return [];
      const decide = prepared.get(belief.id);
      if (catalog.prepareBelief && !decide) return [];
      const history = storage.history(belief.memberId);
      const decision = decide
        ? decide(member(belief), history, decisionAt)
        : decideOffer(belief, member(belief), history, currentCatalog, now);
      if (decision.kind !== "offer") return [];

      const card = transport.cardFormat === "html" ? offerCard(decision.text, labels) : textCard(decision.text, labels);
      if (card === undefined) {
        logger.warn("offer card too long", { groupId, beliefId: belief.id });
        return [];
      }
      return [{ ...located, decision, card }];
    });
    candidates.sort((a, b) => b.index - a.index);

    const chosen = candidates[0];
    if (!chosen) return;
    const { source, decision, card } = chosen;
    const offerId = randomUUID();
    // Reserve synchronously so other groups see this offer while its messages are queued.
    storage.reserveOffer(offerId, decision.basket);
    const { topicId } = source;
    let cardAttempted = false;
    void pacing.enqueue(groupId, topicId, [
      ...[dareLine(source.messageId), ...decision.text.chatLines].map((line) => send(groupId, line, { topicId })),
      async (signal) => {
        cardAttempted = true;
        try {
          const posted = await transport.send(groupId, card, {
            topicId, replyTo: source.messageId, html: transport.cardFormat === "html",
          }, signal);
          storage.recordCard(offerId, posted, Date.now());
        } catch (error) {
          // Only a refused card can be released: an ambiguous one may be in the chat.
          if (error instanceof ChatSendError && !error.ambiguous) cardAttempted = false;
          throw error;
        }
      },
    ], () => {
      if (!cardAttempted) storage.releaseOffer(offerId);
      if (!pacing.stopped) logger.warn("offer send failed", { groupId, offerId });
    });
  }, (groupId) => logger.warn("belief read failed", { groupId }));

  /**
   * Sends a member who needs a wallet to setup. Binding a chat identity to a member's wallet takes
   * proof that the member controls it, so a one-time token is only ever delivered privately:
   *   - an iMessage phone is its own member (Privy's SMS sign-in proves it): the setup line, then the
   *     plain link on its own so the app shows its preview
   *   - a Telegram user: the setup line, then a deep link that opens a private chat with the bot, where
   *     only that user's /start gets the tokened web link (start)
   *   - an iMessage email: the tokened link in a 1:1 iMessage to that handle; the group hears "sent you
   *     the link." One that has never texted Bluff's line can't be sent to: the group hears "text me
   *     first. then call again." instead, and the private send is never retried.
   * `labelled` puts the executor's label on the group line, for a reply about a call.
   */
  async function sendSetup(
    groupId: string, topicId: number | undefined, replyTo: string, handle: string, labelled = false,
  ): Promise<void> {
    const label = (text: string) => (labelled ? callText(text) : text);
    const say = (texts: readonly (readonly [string, SendOptions])[]) => answer(groupId, topicId, texts).then(() => {}, () => {
      if (!pacing.stopped) logger.warn("reply failed", { groupId });
    });
    const line = [label(lines.setup), { replyTo, topicId }] as const;
    if (!setupUrl) return say([line]);
    if (ChatIdentities.isMember(app, handle)) return say([line, [setupUrl, { link: true, topicId }]]);
    if (transport.startLink) {
      return say([line, [transport.startLink(identities.issue(app, handle, Date.now(), "start")), { link: true, topicId }]]);
    }
    if (!transport.direct) return say([line]);
    try {
      await transport.direct(handle, `${setupUrl}?t=${identities.issue(app, handle, Date.now(), "web")}`);
    } catch (error) {
      if (error instanceof ChatSendError && error.contactFirst) return say([[label(lines.textFirst), { replyTo, topicId }]]);
      if (!pacing.stopped) logger.warn("private setup link failed", { groupId });
      return;
    }
    return say([[label(lines.sentLink), { replyTo, topicId }]]);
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

  function splitContext(event: InboundMessage | InboundReaction, fresh: boolean): SplitContext {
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
      fresh,
      members: group,
      wallets: found,
      label: executor.label,
      reply: (messageId, text) => answer(event.groupId, undefined, [[text, { replyTo: messageId }]]),
      post: (text) => answer(event.groupId, topicId, [[text, { topicId }]]),
      react: (messageId, emoji) => transport.react(event.groupId, messageId, emoji).catch(() => {}),
      setup: (messageId) => sendSetup(event.groupId, topicId, messageId, event.handle),
      download: (media) => transport.download(media, botConfig.receipt),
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

  /**
   * A call on a card: by reply or 👍 on that card, or with no reply, the newest card posted before the
   * call by the chat's own order. Each event is handled once, and each member gets one basket per card.
   * Before anything is confirmed: a live card, not already in, a sane amount, a wallet with Bluff's
   * signer, not paused, and enough for one lot of every leg. A redelivered event is looked up by its
   * claim first, so a call a stop interrupted is finished under its stored confirmation and card even
   * once the card has expired.
   */
  async function takeCall(
    event: InboundMessage | InboundReaction, call: Call, findCard: () => Card | undefined, named: boolean,
  ): Promise<void> {
    const { groupId, eventId } = event;
    const topicId = event.kind === "message" ? event.topicId : undefined;
    // A reaction's message is the card it's on.
    const replyTo = event.messageId;
    // One message each, the executor's label on the last.
    const say = (...texts: (string | undefined)[]) => {
      const lines = texts.length ? texts : [undefined];
      const labelled = lines.map((text, index) => (index === lines.length - 1 ? callText(text) : text ?? ""));
      const sent = labelled.filter(Boolean).map((text) => [text, { replyTo, topicId }] as const);
      if (sent.length) post(groupId, sent);
    };

    const seen = members.seenCall(eventId);
    if (seen) {
      // Still running in this process: a redelivery never resumes it alongside.
      if (seen.unfinished && !running.has(eventId)) await execute(event, seen.unfinished, true, replyTo, say);
      return;
    }
    const card = findCard();
    if (!card) return;
    const now = Date.now();
    if (now - card.offeredAt >= config.offerLifetimeMs) {
      if (!named) return;
      members.refuseCall(eventId, card.offerId, event.handle, "expired", now);
      return say(lines.gone);
    }
    // The member behind this chat identity: their phone handle, which keys their wallet.
    const member = identities.member(app, event.handle);
    const caller = member ?? event.handle;
    const refuse = (outcome: CallOutcome, text: string) => {
      members.refuseCall(eventId, card.offerId, caller, outcome, now);
      say(text);
    };
    if (members.holds(card.offerId, caller)) return refuse("already_in", lines.alreadyIn);
    if (call.kind === "too_big") return refuse("too_big", lines.tooBig);
    const basket = storage.basket(card.offerId);
    if (!basket) throw new Error("A posted card has no basket");
    const wallet = member === undefined ? undefined : wallets.member(member);
    if (member === undefined || !wallet || wallet.signer !== "active") {
      members.refuseCall(eventId, card.offerId, caller, "no_wallet", now);
      return void sendSetup(groupId, topicId, replyTo, event.handle, true);
    }
    if (wallet.paused) return refuse("paused", lines.paused);
    const amountMicros = call.kind === "amount" ? call.amountMicros : basket.maxLoss;
    const sized = sizeBasket(basket, amountMicros);
    if (sized.kind === "below_minimum") return refuse("below_minimum", belowMinimumLine(amountMicros, sized.minimumMicros));

    const claimed = members.claimCall(eventId, card.offerId, member, now, () =>
      wallets.recordConfirmation({ handle: member, kind: "basket", ref: card.offerId, amountMicros, eventId, at: now }).id);
    if (claimed === "seen") return;
    if (claimed === "already_in") return say(lines.alreadyIn);
    await execute(event, { offerId: card.offerId, handle: member, amountMicros, ...claimed }, false, replyTo, say);
  }

  /** Carries out a confirmed call and answers it. `resumed` when finishing one a crash interrupted. */
  async function execute(
    event: InboundMessage | InboundReaction, { offerId, handle, amountMicros, confirmationId }: UnfinishedCall,
    resumed: boolean, replyTo: string, say: (...texts: (string | undefined)[]) => void,
  ): Promise<void> {
    const { eventId } = event;
    running.add(eventId);
    const outcome = await executor.callBasket({
      groupId: event.groupId, offerId, handle, amountMicros, confirmationId, resumed,
    }).catch((): ExecutorOutcome => ({ kind: "ambiguous" })).finally(() => running.delete(eventId));
    members.finishCall(eventId, outcome.kind);
    if (outcome.kind === "done" || outcome.kind === "ambiguous") storage.markCalled(offerId);
    // A live executor's own lines (the gas swap, a partial basket's legs) replace the usual one.
    const said = outcome.lines?.length ? outcome.lines : undefined;
    if (outcome.kind === "done") {
      await transport.react(event.groupId, replyTo, "👀").catch(() => {});
      return said ? say(...said) : say();
    }
    say(...said ?? [outcomeLine(outcome, amountMicros)]);
  }

  async function message(event: InboundMessage): Promise<void> {
    const { groupId, handle } = event;
    const now = Date.now();
    // Only the member's own typed words are commands; a forward or a photo caption is chatter.
    const call = event.original ? parseCall(event.text) : undefined;
    const callMe = event.original ? parseCallMe(event.text) : undefined;
    const recent = event.at >= now - botConfig.read.windowMs;
    const forReader = recent && !call && !callMe;
    const fresh = event.text !== "" && event.at >= now - botConfig.retentionMs && storage.addMessage(groupId, {
      messageId: event.messageId, memberId: handle, memberName: event.fallbackName, text: event.text, at: event.at,
      replyTo: event.replyTo, topicId: event.topicId, original: event.original,
    }, forReader ? app : undefined);
    if (fresh && forReader) cadence.message(groupId);

    // A photo with no text isn't stored, so it can't be told from a redelivery.
    if (await splits.handle(splitContext(event, recent && (event.text === "" || fresh)))) return;

    if (callMe) {
      members.setName(handle, callMe, now);
      if (fresh) await transport.react(groupId, event.messageId, "👍").catch(() => {});
      return;
    }
    if (call) {
      const { replyTo } = event;
      return takeCall(event, call, () => replyTo === undefined
        ? storage.newestCard(app, groupId, event)
        : storage.cardForReply(app, groupId, replyTo, event), replyTo !== undefined);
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
    if (await splits.handle(splitContext(event, false))) return;
    if (!event.added || !isThumbsUp(event.emoji)) return;
    await takeCall(event, { kind: "card" }, () => storage.card(event.groupId, event.messageId), true);
  }

  if (!catalog.prepareBelief) logger.info(botConfig.recordedPricesLog);
  const sweep = () => storage.sweep(Date.now());
  sweep();
  // Reads the process stopped before: their messages are stored, so no take is lost.
  for (const groupId of storage.unreadGroups(app, Date.now())) cadence.message(groupId);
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

    async stop(): Promise<void> {
      clearInterval(sweepTimer);
      await Promise.all([pacing.stop(), cadence.stop()]);
    },
  };
}

export type ChatLoop = ReturnType<typeof createChatLoop>;
