// Telegram through grammY: the chat loop's transport, and the updates it receives. Members call by
// replying to a card or giving it a 👍. Reactions only reach a bot that is a group admin. In a private chat,
// "/start <token>" from the setup deep link is that link's own event; anything else a user types there is a DM
// (chatKind "dm", under the private scope dm:telegram:<chat>), all of it said to Bluff. In a group, "/tab" and "/tab@BluffBot" are
// the tab's command, said to Bluff; a command for another bot is chat. A member's Telegram first
// name is what the transport calls them (fallbackName) until Bluff's record has a name.
import { autoRetry } from "@grammyjs/auto-retry";
import { Bot, GrammyError } from "grammy";
import type { Api } from "grammy";
import { displayName } from "../wallets/api.ts";
import { botConfig } from "./config.ts";
import { ChatSendError, chatTarget, dmGroupId, handleFallback } from "./transport.ts";
import type { ChatTransport, InboundEvent } from "./transport.ts";

type TelegramSignal = NonNullable<Parameters<Api["sendChatAction"]>[3]>;
// grammY's Node types use a polyfill, but its HTTP client also accepts Node's native signal.
export const telegramSignal = (signal: AbortSignal) => signal as AbortSignal & TelegramSignal;
/** A definite 4xx: Telegram refused the request, so nothing was posted. Anything else may have been. */
const refused = (error: unknown): error is GrammyError => error instanceof GrammyError && error.error_code >= 400 && error.error_code < 500;

// Emoji, keycaps, flags, skin tones and the joiners and tags inside them.
const emojiParts = /[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0F\u200D\u{E0020}-\u{E007F}]/gu;

/**
 * A Telegram first name as Bluff says it, by the setup page's rules (displayName): the whole name with its emoji
 * left out ("Mary Jane 🌸" is "mary jane"), else its first word ("Kav (work)" is "kav"), else undefined.
 */
export function telegramName(firstName: string): string | undefined {
  const bare = firstName.replace(emojiParts, " ").replace(/\s+/g, " ").trim();
  return displayName(bare) ?? displayName(bare.split(" ")[0]) ?? undefined;
}

/** What the transport calls a Telegram user until Bluff's record has a name: their first name, else their ID's digits. */
const fallbackName = (user: { id: number; first_name: string }) => telegramName(user.first_name) ?? handleFallback(String(user.id));

export function createTelegram(
  token: string,
  logger: Pick<Console, "warn">,
  options: { concurrent?: boolean } = {},
) {
  const bot = new Bot(token);
  // A retry after an ambiguous send failure could post the same message twice.
  bot.api.config.use(
    autoRetry({ rethrowHttpErrors: true, rethrowInternalServerErrors: true }),
    // grammY makes its final polling acknowledgement without a cancellation signal.
    (prev, method, payload, signal) => prev(method, payload,
      signal ?? telegramSignal(AbortSignal.timeout(botConfig.telegramFallbackTimeoutMs))),
  );

  const transport: ChatTransport = {
    app: "telegram",
    cardFormat: "html",
    limits: { messages: 19, windowMs: 60_000, typingRefreshMs: 4_000 },
    async send(groupId, text, { replyTo, requireReply, topicId, html, quote }, signal) {
      const post = async (quoted: string | undefined) => (await bot.api.sendMessage(chatTarget(groupId), text, {
        message_thread_id: topicId,
        // A card shows no preview; a bare link shows its own.
        ...html && { parse_mode: "HTML", link_preview_options: { is_disabled: true } },
        ...replyTo !== undefined && { reply_parameters: {
          message_id: Number(replyTo), allow_sending_without_reply: !requireReply, ...quoted !== undefined && { quote: quoted },
        } },
      }, telegramSignal(signal))).message_id;
      try {
        return String(await post(quote));
      } catch (error) {
        // Telegram refuses a quote it can't find in the message with a 4xx, which posted nothing: one plain reply instead.
        if (quote === undefined || !refused(error) || !/quote/i.test(error.description)) throw new ChatSendError(!refused(error));
      }
      try {
        return String(await post(undefined));
      } catch (error) {
        throw new ChatSendError(!refused(error));
      }
    },
    async react(groupId, messageId, emoji) {
      try {
        await bot.api.setMessageReaction(chatTarget(groupId), Number(messageId), [{ type: "emoji", emoji: emoji as "👀" }]);
      } catch {
        // Some groups disable reactions.
      }
    },
    async typing(groupId, topicId, signal) {
      await bot.api.sendChatAction(chatTarget(groupId), "typing", { message_thread_id: topicId }, telegramSignal(signal));
    },
    // A private chat's ID is its user's ID, and the bot can only write there once the user has started it.
    async direct(handle, text) {
      try {
        await bot.api.sendMessage(handle, text, {}, telegramSignal(AbortSignal.timeout(botConfig.telegramFallbackTimeoutMs)));
      } catch (error) {
        throw new ChatSendError(!refused(error));
      }
    },
    startLink: (start) => `https://t.me/${bot.botInfo.username}?start=${start}`,
  };

  /** Hands the group's messages and reactions to the loop; with `concurrent: true`, uses per-chat FIFO queues so slow LLM calls never block other chats. */
  function listen(receive: (event: InboundEvent) => Promise<void>): void {
    const chatQueues = new Map<string, Promise<void>>();
    const enqueueChat = (chatKey: string, work: () => Promise<void>) => {
      if (!options.concurrent) return work();
      const prev = chatQueues.get(chatKey) ?? Promise.resolve();
      const next = prev.catch(() => {}).then(work).catch((error) => {
        logger.warn("telegram chat handler failed", { error: error instanceof Error ? error.message : String(error) });
      });
      chatQueues.set(chatKey, next);
      void next.finally(() => {
        if (chatQueues.get(chatKey) === next) chatQueues.delete(chatKey);
      });
      return undefined;
    };

    bot.on("message", (ctx) => {
      const { chat, from, message } = ctx;
      const chatKey = String(chat.id);
      if (chat.type === "private") {
        // Only the user's own words: never a bot, a forward or someone else in the chat.
        if (!from || from.is_bot || from.id !== chat.id || message.forward_origin !== undefined) return;
        const eventId = `telegram:private:${chat.id}:${message.message_id}`;
        // The deep link's own "/start <token>", typed by its user.
        const start = /^\/start ([A-Za-z0-9_-]{1,64})$/.exec(message.text ?? "");
        if (start) {
          return enqueueChat(chatKey, () => receive({ kind: "start", eventId, handle: String(from.id), token: start[1]!, at: message.date * 1_000 }));
        }
        const text = message.text ?? message.caption;
        if (text === undefined) return;
        const photo = message.photo?.at(-1);
        return enqueueChat(chatKey, () => receive({
          kind: "message", eventId, groupId: dmGroupId("telegram", String(chat.id)), messageId: String(message.message_id),
          handle: String(from.id), fallbackName: fallbackName(from), text,
          media: photo ? [{ url: photo.file_id, mimeType: "image/jpeg" }] : [],
          original: message.text !== undefined, at: message.date * 1_000,
          replyTo: message.reply_to_message ? String(message.reply_to_message.message_id) : undefined,
          directed: true, directedText: text, username: from.username?.toLowerCase() ?? null, chatKind: "dm",
        }));
      }
      if ((chat.type !== "group" && chat.type !== "supergroup") || !from || from.is_bot
        || from.id === ctx.me.id || message.sender_chat) return;
      // A photo's largest size. Telegram sends photos as JPEG.
      const photo = message.photo?.at(-1);
      const text = message.text ?? message.caption;
      if (text === undefined) return;
      // "/tab" or "/tab@BluffBot …" is Bluff's own command; "/tab@OtherBot" is another bot's, so it's chat. Leading
      // whitespace changes neither: the tab's parser trims it too.
      const username = (ctx.me.username ?? "").toLowerCase();
      const botCommand = /^\s*\/([a-z0-9_]+)(?:@([a-z0-9_]+))?(?=\s|$)/i.exec(text);
      const ownCommand = botCommand !== null && botCommand[1]!.toLowerCase() === "tab"
        && (botCommand[2] === undefined || botCommand[2].toLowerCase() === username);
      const otherBots = botCommand?.[2] !== undefined && botCommand[2].toLowerCase() !== username;
      const mention = new RegExp(`(?<![\\w@])@${ctx.me.username}(?!\\w)`, "gi");
      const directed = message.reply_to_message?.from?.id === ctx.me.id || mention.test(text) || ownCommand;
      // The command keeps its "/tab"; only its "@BluffBot" goes, like a mention.
      const directedText = ownCommand ? text.replace(/^(\s*\/[a-z0-9_]+)@[a-z0-9_]+/i, "$1").replace(mention, "") : text.replace(mention, "");
      return enqueueChat(chatKey, () => receive({
        kind: "message",
        eventId: `telegram:${chat.id}:${message.message_id}`,
        groupId: String(chat.id),
        messageId: String(message.message_id),
        handle: String(from.id),
        fallbackName: fallbackName(from),
        text,
        media: photo ? [{ url: photo.file_id, mimeType: "image/jpeg" }] : [],
        // A caption comes with media, and a forward is someone else's words.
        original: message.text !== undefined && message.forward_origin === undefined && !message.is_automatic_forward && !otherBots,
        at: message.date * 1_000,
        replyTo: message.reply_to_message ? String(message.reply_to_message.message_id) : undefined,
        topicId: message.is_topic_message ? message.message_thread_id : undefined,
        directed,
        directedText,
        username: from.username?.toLowerCase() ?? null,
      }));
    });

    bot.on("message_reaction", (ctx) => {
      const { chat, user, message_id: messageId, date, old_reaction: before, new_reaction: after } = ctx.messageReaction;
      const dm = chat.type === "private";
      if ((!dm && chat.type !== "group" && chat.type !== "supergroup") || !user || user.is_bot || (dm && user.id !== chat.id)) return;
      const emojis = (list: typeof after) => list.flatMap((reaction) => reaction.type === "emoji" ? [reaction.emoji as string] : []);
      const had = new Set(emojis(before));
      const added = emojis(after).filter((emoji) => !had.has(emoji));
      const base = {
        kind: "reaction" as const, groupId: dm ? dmGroupId("telegram", String(chat.id)) : String(chat.id), messageId: String(messageId),
        handle: String(user.id), fallbackName: fallbackName(user), added: true, at: date * 1_000, ...dm && { chatKind: "dm" as const },
      };
      const chatKey = String(chat.id);
      return enqueueChat(chatKey, () => added.reduce((done, emoji, index) => done.then(() => receive({
        ...base, emoji, eventId: `telegram:${chat.id}:reaction:${ctx.update.update_id}:${index}`,
      })), Promise.resolve()));
    });

    bot.catch(({ ctx }) => logger.warn("telegram update failed", { groupId: ctx.chat?.id, updateId: ctx.update.update_id }));
  }

  return { bot, transport, listen };
}

export const telegramUpdates = ["message", "message_reaction"] as const;
