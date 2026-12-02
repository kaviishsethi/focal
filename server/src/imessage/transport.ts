// iMessage through Linq: the chat loop's transport, and the mapping from stored webhook events to
// the loop's inbound events. Linq gives no display names, so the fallback name is "…1234".
import { fetchCapped } from "../bot/media.ts";
import { ChatSendError, handleFallback } from "../bot/transport.ts";
import type { ChatTransport, InboundEvent } from "../bot/transport.ts";
import type { ChatEvent } from "./events.ts";
import { LinqError } from "./linq.ts";
import type { LinqClient } from "./linq.ts";

/** Sent message IDs kept to recognise replies to Bluff. */
const rememberedSends = 1_000;
/** iMessage's tapbacks as emoji. A custom reaction carries its own emoji; stickers have none. */
export const tapbacks: Record<string, string> = {
  love: "❤️", like: "👍", dislike: "👎", laugh: "😂", emphasize: "‼️", question: "❓",
};

export function createLinqTransport(
  client: Pick<LinqClient, "sendText" | "sendLink" | "addReaction" | "startTyping" | "createChat">,
  /** Bluff's own number (LINQ_LINE). */
  line: string,
  /** The group's known members: who a send goes to, for Linq's per-pair limit. */
  recipients: (groupId: string) => readonly string[],
  /** Fetches media from Linq's URLs. */
  request: typeof fetch = fetch,
) {
  const sent = new Set<string>();

  const transport: ChatTransport = {
    app: "imessage",
    cardFormat: "text",
    // Linq allows 30 messages a minute per pair; a typing indicator lasts about 85 seconds.
    limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
    async send(groupId, text, { replyTo, link }) {
      const route = { chatId: groupId, from: line, to: recipients(groupId).filter((handle) => handle !== line) };
      try {
        const { messageId } = link
          ? await client.sendLink(route, text)
          : await client.sendText(route, text, replyTo === undefined ? undefined : { messageId: replyTo });
        sent.add(messageId);
        if (sent.size > rememberedSends) sent.delete(sent.values().next().value!);
        return messageId;
      } catch (error) {
        // Anything thrown before Linq answered, other than a LinqError marked ambiguous, was never sent.
        throw new ChatSendError(error instanceof LinqError && error.ambiguous);
      }
    },
    async react(_groupId, messageId, emoji) {
      try {
        await client.addReaction(messageId, { type: "custom", emoji });
      } catch {
        // Best effort.
      }
    },
    async typing(groupId) {
      await client.startTyping(groupId);
    },
    download: (media, limits) => fetchCapped(media.url, limits, request),
    // A new 1:1 chat from Bluff's line to this handle: what reaches an iMessage email privately.
    async direct(handle, text) {
      try {
        await client.createChat(line, [handle], text);
      } catch (error) {
        throw new ChatSendError(error instanceof LinqError && error.ambiguous);
      }
    },
  };

  /** The loop's view of a stored Linq event. Group chats only. */
  function inbound(event: ChatEvent, eventId: string, now = Date.now()): InboundEvent | undefined {
    switch (event.type) {
      case "message.received": {
        if (event.isGroup === false) return;
        const directed = /\bbluff\b/i.test(event.text) || (event.replyTo !== undefined && sent.has(event.replyTo));
        return {
          kind: "message", eventId, groupId: event.chatId, messageId: event.messageId, handle: event.senderHandle,
          fallbackName: handleFallback(event.senderHandle), text: event.text,
          media: event.media.map(({ url, mimeType }) => ({ url, mimeType })),
          // Without Linq's sent time a call can't be matched to the cards posted before it. An event
          // stored before textOnly existed has none, so it's chatter too.
          original: event.textOnly === true && event.sentAt !== null,
          at: event.sentAt ?? now, replyTo: event.replyTo, directed, directedText: event.text,
        };
      }
      case "reaction.added":
      case "reaction.removed": {
        if (event.isFromMe) return;
        const emoji = event.reactionType === "custom" ? event.emoji : tapbacks[event.reactionType];
        if (emoji === undefined) return;
        return {
          kind: "reaction", eventId, groupId: event.chatId, messageId: event.messageId, handle: event.senderHandle,
          fallbackName: handleFallback(event.senderHandle), emoji, added: event.type === "reaction.added",
          at: event.reactedAt,
        };
      }
      case "participant.added":
      case "participant.removed":
        if (event.participantHandle === line) return;
        return {
          kind: "membership", eventId, groupId: event.chatId, handle: event.participantHandle,
          fallbackName: handleFallback(event.participantHandle), joined: event.type === "participant.added", at: event.at,
        };
    }
  }

  return { transport, inbound };
}
