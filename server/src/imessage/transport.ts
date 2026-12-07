// iMessage through messages.dev: the chat loop's transport, and the mapping from stored webhook
// events to the loop's inbound events. A message's canonical ID is its msg_ ID; a reply names its
// parent by GUID, which storage maps back. messages.dev gives no display names, so the fallback
// name is "…1234". A chat messages.dev says is a 1:1 is a DM, under its private scope dm:imessage:<chat> (dmGroupId):
// everything said in it is said to focal.
import { ChatSendError, chatTarget, dmGroupId, handleFallback } from "../bot/transport.ts";
import type { ChatTransport, InboundEvent } from "../bot/transport.ts";
import { MessagesDevError, tapbackTypes } from "./client.ts";
import type { MessagesDevClient, Tapback } from "./client.ts";
import type { ChatEvent, LineMessage } from "./events.ts";
import type { IMessageStorage } from "./storage.ts";

/** How long a send waits for messages.dev's message.sent before it counts as ambiguous. */
export const deliveryTimeoutMs = 30_000;

/** iMessage's tapbacks as emoji. There are no custom emoji. */
export const tapbacks: Record<Tapback, string> = {
  love: "❤️", like: "👍", dislike: "👎", laugh: "😂", emphasize: "‼️", question: "❓",
};

/** focal's 👀 ("on it") has no tapback, so it goes out as this one. */
export const eyesTapback: Tapback = "like";

/** The tapback focal sends for an emoji. Throws for one with no tapback. */
export function tapbackFor(emoji: string): Tapback {
  if (emoji === "👀") return eyesTapback;
  const type = tapbackTypes.find((candidate) => tapbacks[candidate] === emoji);
  if (!type) throw new Error(`No iMessage tapback for ${emoji}`);
  return type;
}

export function createIMessageTransport(
  client: Pick<MessagesDevClient, "sendMessage" | "sendReaction" | "typing" | "outboxStatus" | "isGroup">,
  storage: Pick<IMessageStorage, "sentMessage" | "lineMessage" | "isGroup" | "setGroup" | "verifiedGroup">,
) {
  /** Sends waiting for their message.sent, by outbox item. */
  const waiting = new Map<string, () => void>();

  /**
   * The message an outbox item became. Waits for message.sent; past the timeout, one outbox check
   * tells a failed send (refused) from one that may still have gone (ambiguous).
   */
  async function deliver(outboxId: string, signal?: AbortSignal): Promise<LineMessage> {
    const found = storage.sentMessage(outboxId);
    if (found) return found;
    const arrived = await new Promise<boolean>((resolve) => {
      const done = (value: boolean) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        waiting.delete(outboxId);
        resolve(value);
      };
      const abort = () => done(false);
      const timer = setTimeout(() => done(false), deliveryTimeoutMs);
      waiting.set(outboxId, () => {
        if (storage.sentMessage(outboxId)) done(true);
      });
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
    const sent = arrived ? storage.sentMessage(outboxId) : undefined;
    if (sent) return sent;
    if (signal?.aborted) throw new ChatSendError(true);
    const status = await client.outboxStatus(outboxId).catch(() => undefined);
    throw new ChatSendError(status !== "failed");
  }

  async function sendTo(to: string, text: string, replyTo: string | undefined, signal?: AbortSignal): Promise<LineMessage> {
    let outboxId: string;
    try {
      outboxId = await client.sendMessage(to, text, replyTo);
    } catch (error) {
      // Anything thrown before messages.dev answered, other than an error marked ambiguous, was never sent.
      const known = error instanceof MessagesDevError;
      throw new ChatSendError(known && error.ambiguous, { contactFirst: known && error.code === "contact_has_not_messaged" });
    }
    return deliver(outboxId, signal);
  }

  const transport: ChatTransport = {
    app: "imessage",
    cardFormat: "text",
    // messages.dev's guidance is a message a second per line, which the client keeps across every chat;
    // its typing indicator shows for a few seconds.
    limits: { messages: 60, windowMs: 60_000, typingRefreshMs: 5_000 },
    // A bare link goes as plain text: iMessage previews it either way.
    send: async (groupId, text, { replyTo }, signal) => (await sendTo(chatTarget(groupId), text, replyTo, signal)).messageId,
    async react(groupId, messageId, emoji) {
      const type = tapbackFor(emoji);
      try {
        await client.sendReaction(chatTarget(groupId), messageId, type);
      } catch {
        // Best effort.
      }
    },
    async typing(groupId) {
      await client.typing(chatTarget(groupId));
    },
    // A 1:1 message from focal's line to this handle: what reaches an Apple ID privately. It must have
    // messaged the line first (contactFirst otherwise).
    async direct(handle, text) {
      await sendTo(handle, text, undefined);
    },
  };

  /** Call when a webhook was stored: a waiting send may have its message.sent. */
  function delivered(): void {
    for (const check of [...waiting.values()]) check();
  }

  /** Whether a chat is a group, asked of messages.dev once and then kept. */
  async function isGroup(chatId: string): Promise<boolean> {
    const known = storage.isGroup(chatId);
    if (known !== undefined) return known;
    // A chat missing from the newest ones is taken as a group, the way an unknown one always was, but not verified.
    const answered = await client.isGroup(chatId);
    const group = answered ?? true;
    storage.setGroup(chatId, group, answered !== undefined);
    return group;
  }

  /**
   * Whether messages.dev positively says a chat is a group, asked again while it's only assumed: the group's tab
   * (TabLoopDeps.onGroupVerified) changes nothing in a chat that may be a 1:1. False when it can't tell.
   */
  async function verifyGroup(chatId: string): Promise<boolean> {
    const known = storage.verifiedGroup(chatId);
    if (known !== undefined) return known;
    const answered = await client.isGroup(chatId).catch(() => undefined);
    if (answered === undefined) return false;
    storage.setGroup(chatId, answered, true);
    return answered;
  }

  /** The loop's view of a stored event: a group's, or a 1:1 chat's under its private scope. */
  async function inbound(event: ChatEvent, eventId: string): Promise<InboundEvent | undefined> {
    const dm = !(await isGroup(event.chatId));
    const groupId = dm ? dmGroupId("imessage", event.chatId) : event.chatId;
    const chatKind = dm ? { chatKind: "dm" as const } : {};
    switch (event.type) {
      case "message.received": {
        const parent = event.replyToGuid === undefined ? undefined : storage.lineMessage(event.replyToGuid);
        // A parent the line never saw keeps its GUID: it matches no card.
        const replyTo = parent?.messageId ?? event.replyToGuid;
        return {
          kind: "message", eventId, groupId, messageId: event.messageId, handle: event.senderHandle,
          fallbackName: handleFallback(event.senderHandle), text: event.text, media: event.media,
          original: event.textOnly, at: event.sentAt, replyTo,
          directed: dm || /\b(?:focal|bluff)\b/i.test(event.text) || parent?.fromMe === true, directedText: event.text, ...chatKind,
        };
      }
      case "reaction.added":
      case "reaction.removed": {
        if (!Object.hasOwn(tapbacks, event.reactionType)) return;
        const emoji = tapbacks[event.reactionType as Tapback];
        return {
          kind: "reaction", eventId, groupId,
          messageId: storage.lineMessage(event.messageId)?.messageId ?? event.messageId,
          handle: event.senderHandle, fallbackName: handleFallback(event.senderHandle), emoji, added: event.added,
          at: event.sentAt, ...chatKind,
        };
      }
    }
  }

  return { transport, inbound, delivered, verifyGroup };
}
