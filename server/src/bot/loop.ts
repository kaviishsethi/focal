// Bluff's chat loop, the same on every chat app: read the group, offer a card, take calls, and hand
// split events to the split flow. The transport (Telegram or Linq) only moves messages.
import { randomUUID } from "node:crypto";
import { config, decideOffer, eventBlock, retrieveMarkets, sizeBasket } from "../basket/index.ts";
import type { Belief } from "../basket/index.ts";
import type { ChatWindow } from "../reader/types.ts";
import type { MemberWallet, WalletStorage } from "../wallets/storage.ts";
import { Cadence } from "./cadence.ts";
import type { CatalogProvider, PreparedOffer, ReadMarkets } from "./catalog.ts";
import { isThumbsUp, parseCall, parseCallMe } from "./commands.ts";
import type { Call } from "./commands.ts";
import { botConfig } from "./config.ts";
import type { Executor, ExecutorOutcome } from "./executor.ts";
import type { ChatMembers } from "./members.ts";
import { Pacing } from "./pacing.ts";
import type { Line } from "./pacing.ts";
import { noSplits } from "./splits.ts";
import type { SplitContext, SplitHandler } from "./splits.ts";
import type { BotStorage, Card } from "./storage.ts";
import { ChatSendError } from "./transport.ts";
import type { ChatTransport, InboundEvent, InboundMessage, InboundReaction, SendOptions } from "./transport.ts";
import { belowMinimumLine, dareLine, lines, offerCard, outcomeLine, stockLine, textCard } from "./voice.ts";

export interface LoopDeps {
  transport: ChatTransport;
  storage: BotStorage;
  members: ChatMembers;
  wallets: Pick<WalletStorage, "member" | "recordConfirmation" | "confirmationForEvent">;
  executor: Executor;
  splits?: SplitHandler;
  catalog: CatalogProvider;
  readBeliefs: (window: ChatWindow, now: number) => Promise<Belief[]>;
  readMarkets: ReadMarkets;
  /** `${BLUFF_PUBLIC_URL}/setup`, or undefined when BLUFF_PUBLIC_URL isn't set. */
  setupUrl?: string;
  logger: Pick<Console, "info" | "warn">;
  random?: () => number;
}

export function createChatLoop({
  transport, storage, members, wallets, executor, splits = noSplits, catalog, readBeliefs, readMarkets, setupUrl,
  logger, random = Math.random,
}: LoopDeps) {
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

  function reply(groupId: string, topicId: number | undefined, replyTo: string, ...texts: string[]): void {
    void answer(groupId, topicId, texts.map((text) => [text, { replyTo, topicId }] as const)).catch(() => {
      if (!pacing.stopped) logger.warn("reply failed", { groupId });
    });
  }

  const cadence = new Cadence(async (groupId, readAt) => {
    const stored = storage.window(groupId, readAt);
    if (stored.messages.length === 0) return;
    // Names are resolved when read, so a name given later applies to the whole window.
    const window: typeof stored = { ...stored, messages: stored.messages.map((message) =>
      ({ ...message, memberName: members.name(message.memberId, message.memberName) })) };

    const beliefs = await readBeliefs(window, readAt);
    const now = Date.now();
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
          storage.recordCard(offerId, posted);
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

  function splitContext(event: InboundMessage | InboundReaction): SplitContext {
    const group = members.list(event.groupId);
    const found = new Map<string, MemberWallet>();
    for (const { handle } of group) {
      const wallet = wallets.member(handle);
      if (wallet) found.set(handle, wallet);
    }
    return {
      event,
      members: group,
      wallets: found,
      reply: (messageId, text) => answer(event.groupId, undefined, [[text, { replyTo: messageId }]]),
      confirmShare: async ({ reference, revision, amountMicros }) => {
        const confirmation = wallets.recordConfirmation({
          handle: event.handle, kind: "share", ref: `${reference}#${revision}`, amountMicros, eventId: event.eventId,
          at: Date.now(),
        });
        return executor.payShare({
          groupId: event.groupId, reference, revision, handle: event.handle, amountMicros,
          confirmationId: confirmation.id,
        }).catch((): ExecutorOutcome => ({ kind: "ambiguous" }));
      },
    };
  }

  /**
   * The checks before a call may spend: a live card, a sane amount, a wallet with Bluff's signer, not
   * paused, and enough for one lot of every leg. Then the member's confirmation, recorded under this
   * chat event. Undefined (after saying why) when the call stops here.
   */
  function confirm(
    event: InboundMessage | InboundReaction, call: Call, card: Card,
    say: (...texts: string[]) => void, sendSetup: () => void,
  ): { id: number; amountMicros: bigint } | undefined {
    const { groupId, handle, eventId } = event;
    const now = Date.now();
    if (now - card.offeredAt >= config.offerLifetimeMs) {
      members.finishCall(eventId, "expired");
      return void say(lines.gone);
    }
    if (call.kind === "too_big") {
      members.finishCall(eventId, "too_big");
      return void say(lines.tooBig);
    }
    const basket = storage.basket(card.offerId);
    if (!basket) throw new Error("A posted card has no basket");
    const wallet = wallets.member(handle);
    if (!wallet || wallet.signer !== "active") {
      members.finishCall(eventId, "no_wallet");
      return void sendSetup();
    }
    if (wallet.paused) {
      members.finishCall(eventId, "paused");
      return void say(lines.paused);
    }
    const amountMicros = call.kind === "amount" ? call.amountMicros : basket.maxLoss;
    const sized = sizeBasket(basket, amountMicros);
    if (sized.kind === "below_minimum") {
      members.finishCall(eventId, "below_minimum");
      return void say(belowMinimumLine(amountMicros, sized.minimumMicros));
    }
    const { id } = wallets.recordConfirmation({ handle, kind: "basket", ref: card.offerId, amountMicros, eventId, at: now });
    return { id, amountMicros };
  }

  /**
   * A call on a card: by reply or 👍 on that card, or with no reply, the group's newest card while it
   * lasts. Each event is handled once, and each member gets one basket per card.
   */
  async function takeCall(event: InboundMessage | InboundReaction, call: Call, card: Card | undefined, named: boolean): Promise<void> {
    if (!card) return;
    const { groupId, handle, eventId } = event;
    const now = Date.now();
    const topicId = event.kind === "message" ? event.topicId : undefined;
    const replyTo = event.kind === "message" ? event.messageId : card.messageId;
    const say = (...texts: string[]) => reply(groupId, topicId, replyTo, ...texts);
    // Seen before: never begun again, only resumed if it was in flight when the process stopped.
    if (members.callOutcome(eventId) !== undefined) return resumeCall(event, say, replyTo);
    const expired = now - card.offeredAt >= config.offerLifetimeMs;
    if (expired && !named) return;
    const begun = members.beginCall(eventId, card.offerId, handle, now);
    if (begun === "seen") return;
    // The link goes on its own, so the app shows its preview.
    const sendSetup = () => void answer(groupId, topicId, [
      [lines.setup, { replyTo, topicId }],
      ...setupUrl ? [[setupUrl, { link: true, topicId }] as const] : [],
    ]).catch(() => {
      if (!pacing.stopped) logger.warn("reply failed", { groupId });
    });
    if (begun === "already_in") return say(lines.alreadyIn);
    let confirmation: { id: number; amountMicros: bigint } | undefined;
    try {
      confirmation = confirm(event, call, card, say, sendSetup);
    } catch (error) {
      // Nothing was recorded, so the member may call again.
      members.finishCall(eventId, "failed");
      throw error;
    }
    if (!confirmation) return;
    return execute(event, card.offerId, confirmation, say, replyTo);
  }

  /**
   * The resume hook: a redelivered call that was still in flight when the process stopped. The
   * executor carries on from its stored steps (it never signs one again) and this says how it ended.
   * One that never got as far as a recorded confirmation moved nothing, so the member may call again.
   */
  async function resumeCall(event: InboundMessage | InboundReaction, say: (...texts: string[]) => void, replyTo: string): Promise<void> {
    const { eventId } = event;
    if (running.has(eventId) || members.callOutcome(eventId) !== null) return;
    const confirmation = wallets.confirmationForEvent(eventId);
    if (!confirmation) return members.finishCall(eventId, "failed");
    if (confirmation.kind !== "basket" || confirmation.handle !== event.handle) return;
    // The card the call was confirmed on, whatever card this redelivery resolves to now.
    return execute(event, confirmation.ref, confirmation, say, replyTo);
  }

  async function execute(
    event: InboundMessage | InboundReaction, offerId: string, confirmation: { id: number; amountMicros: bigint },
    say: (...texts: string[]) => void, replyTo: string,
  ): Promise<void> {
    const { groupId, handle, eventId } = event;
    const { amountMicros } = confirmation;
    running.add(eventId);
    const outcome = await executor.callBasket({
      groupId, offerId, handle, amountMicros, confirmationId: confirmation.id,
    }).catch((): ExecutorOutcome => ({ kind: "ambiguous" })).finally(() => running.delete(eventId));
    members.finishCall(eventId, outcome.kind);
    if (outcome.kind === "done" || outcome.kind === "ambiguous") storage.markCalled(offerId);
    if (outcome.kind === "done") {
      await transport.react(groupId, replyTo, "👀").catch(() => {});
      const texts = [...executor.label ? [executor.label] : [], ...outcome.lines ?? []];
      if (texts.length) say(...texts);
      return;
    }
    say(...outcome.lines?.length ? outcome.lines : [outcomeLine(outcome, amountMicros)!]);
  }

  async function message(event: InboundMessage): Promise<void> {
    const { groupId, handle } = event;
    const now = Date.now();
    const call = parseCall(event.text);
    const callMe = parseCallMe(event.text);
    const fresh = event.text !== "" && event.at >= now - botConfig.retentionMs && storage.addMessage(groupId, {
      messageId: event.messageId, memberId: handle, memberName: event.fallbackName, text: event.text, at: event.at,
      replyTo: event.replyTo, topicId: event.topicId,
    });
    const recent = event.at >= now - botConfig.read.windowMs;
    if (fresh && recent && !call && !callMe) cadence.message(groupId);

    if (await splits.handle(splitContext(event))) return;

    if (callMe) {
      members.setName(handle, callMe, now);
      if (fresh) await transport.react(groupId, event.messageId, "👍").catch(() => {});
      return;
    }
    if (call) {
      const card = event.replyTo === undefined ? storage.newestCard(groupId) : storage.cardForReply(groupId, event.replyTo);
      return takeCall(event, call, card, event.replyTo !== undefined);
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
    if (await splits.handle(splitContext(event))) return;
    if (!event.added || !isThumbsUp(event.emoji)) return;
    await takeCall(event, { kind: "card" }, storage.card(event.groupId, event.messageId), true);
  }

  if (!catalog.prepareBelief) logger.info(botConfig.recordedPricesLog);
  const sweep = () => storage.sweep(Date.now());
  sweep();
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
      if (event.kind === "membership") {
        if (event.joined) members.see(event.groupId, event.handle, event.fallbackName, event.at);
        else members.leave(event.groupId, event.handle);
        return;
      }
      members.see(event.groupId, event.handle, event.fallbackName, Date.now());
      if (event.kind === "message") await message(event);
      else await reaction(event);
    },

    async stop(): Promise<void> {
      clearInterval(sweepTimer);
      await Promise.all([pacing.stop(), cadence.stop()]);
    },
  };
}

export type ChatLoop = ReturnType<typeof createChatLoop>;
