import { randomUUID } from "node:crypto";
import { autoRetry } from "@grammyjs/auto-retry";
import { Bot, GrammyError } from "grammy";
import type { Api } from "grammy";
import { decideOffer, eventBlock, retrieveMarkets } from "../basket/index.ts";
import type { Belief } from "../basket/index.ts";
import type { ChatWindow } from "../reader/types.ts";
import { Cadence } from "./cadence.ts";
import type { CatalogProvider, PreparedOffer, ReadMarkets } from "./catalog.ts";
import { botConfig } from "./config.ts";
import { Pacing } from "./pacing.ts";
import type { TelegramSignal } from "./pacing.ts";
import type { BotStorage, GroupMessage } from "./storage.ts";
import { dareLine, offerCard, stockLine } from "./voice.ts";

interface BotDeps {
  storage: BotStorage;
  catalog: CatalogProvider;
  readBeliefs: (window: ChatWindow, now: number) => Promise<Belief[]>;
  readMarkets: ReadMarkets;
  logger: Pick<Console, "info" | "warn">;
  random?: () => number;
}

export function createBot(
  token: string, { storage, catalog, readBeliefs, readMarkets, logger, random = Math.random }: BotDeps,
) {
  const bot = new Bot(token);
  // A retry after an ambiguous send failure could post the same message twice.
  bot.api.config.use(
    autoRetry({ rethrowHttpErrors: true, rethrowInternalServerErrors: true }),
    // grammY makes its final polling acknowledgement without a cancellation signal.
    (prev, method, payload, signal) => prev(method, payload,
      signal ?? AbortSignal.timeout(botConfig.telegramFallbackTimeoutMs) as AbortSignal & TelegramSignal),
  );
  const pacing = new Pacing(bot.api, random);
  const pendingStock = new Set<string>();

  const cadence = new Cadence(async (groupId, readAt) => {
    const window = storage.window(groupId, readAt);
    if (window.messages.length === 0) return;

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

      const card = offerCard(decision.text, !catalog.prepareBelief);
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
    const topic = { message_thread_id: source.topicId };
    let cardAttempted = false;
    void pacing.enqueue(groupId, source.topicId, [
      ...[dareLine(source.messageId), ...decision.text.chatLines].map((line) =>
        (signal: TelegramSignal) => bot.api.sendMessage(groupId, line, topic, signal)),
      async (signal) => {
        cardAttempted = true;
        try {
          const sent = await bot.api.sendMessage(groupId, card, {
            ...topic,
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            reply_parameters: { message_id: Number(source.messageId), allow_sending_without_reply: true },
            reply_markup: { inline_keyboard: [[{
              text: decision.text.card.buttonLabel,
              url: `https://t.me/${bot.botInfo.username}/${botConfig.miniAppName}?startapp=${offerId}`,
            }]] },
          }, signal);
          storage.recordCard(offerId, sent.message_id);
        } catch (error) {
          if (error instanceof GrammyError && error.error_code >= 400 && error.error_code < 500) {
            cardAttempted = false;
          }
          throw error;
        }
      },
    ], () => {
      if (!cardAttempted) storage.releaseOffer(offerId);
      if (!pacing.stopped) logger.warn("offer send failed", { groupId, offerId });
    });
  }, (groupId) => logger.warn("belief read failed", { groupId }));

  bot.on("message", (ctx) => {
    const { chat, from, message } = ctx;
    if ((chat.type !== "group" && chat.type !== "supergroup") || !from || from.is_bot
      || from.id === ctx.me.id || message.sender_chat || pacing.stopped) return;

    const text = message.text ?? message.caption;
    const now = Date.now();
    if (text === undefined || message.date * 1_000 < now - botConfig.retentionMs) return;
    const groupId = String(chat.id);
    const source: GroupMessage = {
      messageId: String(message.message_id),
      memberId: String(from.id),
      memberName: [from.first_name, from.last_name].filter(Boolean).join(" "),
      text,
      at: message.date * 1_000,
      replyTo: message.reply_to_message ? String(message.reply_to_message.message_id) : undefined,
      topicId: message.is_topic_message ? message.message_thread_id : undefined,
    };
    if (!storage.addMessage(groupId, source)) return;
    if (source.at >= now - botConfig.read.windowMs) cadence.message(groupId);

    const mention = new RegExp(`(?<![\\w@])@${ctx.me.username}(?!\\w)`, "gi");
    if (pendingStock.has(groupId) || source.at < now - botConfig.read.windowMs
      || (message.reply_to_message?.from?.id !== ctx.me.id && !mention.test(text))) return;
    const line = stockLine(text.replace(mention, ""));
    if (line === undefined) return;

    pendingStock.add(groupId);
    void pacing.enqueue(groupId, source.topicId, [
      (signal) => bot.api.sendMessage(groupId, line, {
        message_thread_id: source.topicId,
        reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
      }, signal),
    ], () => {
      if (!pacing.stopped) logger.warn("stock reply failed", { groupId, messageId: source.messageId });
    }).finally(() => pendingStock.delete(groupId));
  });

  bot.catch(({ ctx }) => logger.warn("telegram update failed", { groupId: ctx.chat?.id, updateId: ctx.update.update_id }));
  const sweep = () => storage.sweep(Date.now());
  sweep();
  const sweepTimer = setInterval(() => {
    try {
      sweep();
    } catch {
      logger.warn("storage sweep failed");
    }
  }, botConfig.sweepMs);
  if (!catalog.prepareBelief) logger.info(botConfig.recordedPricesLog);

  return {
    bot,
    async stop() {
      clearInterval(sweepTimer);
      await Promise.all([pacing.stop(), cadence.stop()]);
    },
  };
}

export async function reactToCalledOffer(api: Api, groupId: string, messageId: number): Promise<void> {
  try {
    await api.setMessageReaction(groupId, messageId, [{ type: "emoji", emoji: "👀" }]);
  } catch {
    // Some groups disable reactions.
  }
}
