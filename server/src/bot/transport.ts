// What the chat loop needs from a chat app. Telegram (telegram.ts) and iMessage through messages.dev
// (imessage/transport.ts) each provide one.
import type { ChatApp } from "../wallets/identities.ts";

/**
 * A group chat, or a member's own 1:1 chat with focal. An event that leaves it out is a group's: every transport
 * before DMs, and every test, says nothing.
 */
export type ChatKind = "group" | "dm";

/**
 * A 1:1 chat's private scope: "dm:<app>:<target>", where the target is what the transport sends to (a Telegram
 * private chat's ID, an iMessage handle or chat). Everything focal keeps for a DM (its cards, beliefs, positions) is
 * under this group ID, so no group's board, roast or recap ever reads it, and the public pages refuse it (isDmGroup).
 */
export function dmGroupId(app: ChatApp, target: string): string {
  return `dm:${app}:${target}`;
}

/** Whether a group ID is a 1:1 chat's private scope (dmGroupId). */
export const isDmGroup = (groupId: string) => groupId.startsWith("dm:");

/** The chat a group ID sends to: a DM scope's target, else the group ID itself. */
export function chatTarget(groupId: string): string {
  if (!isDmGroup(groupId)) return groupId;
  const app = groupId.indexOf(":", 3);
  return app === -1 ? groupId.slice(3) : groupId.slice(app + 1);
}

/** A photo or file on a message: a URL on iMessage, a file ID on Telegram. Its presence makes a message not original. */
export interface InboundMedia {
  url: string;
  mimeType: string;
}

export interface InboundMessage {
  kind: "message";
  /** Unique per chat event and stable across redelivery: confirmations are recorded under it. */
  eventId: string;
  groupId: string;
  messageId: string;
  /** The member's handle: their phone number on iMessage, their user ID on Telegram. */
  handle: string;
  /** What the transport knows to call the member until focal's record has a name. */
  fallbackName: string;
  text: string;
  media: readonly InboundMedia[];
  /**
   * The member's own typed words: not forwarded, no media (on iMessage, text alone, not a voice memo).
   * Only an original message can be a command; anything else is chatter.
   */
  original: boolean;
  /** When the member sent it, by the chat app's clock. */
  at: number;
  replyTo?: string;
  topicId?: number;
  /** A mention of focal or a reply to one of its messages, with the mention removed from `directedText`. */
  directed: boolean;
  directedText: string;
  /**
   * Telegram only: the sender's @username, lowercased without its "@", or null when they have none. An "@name" on the
   * tab resolves only against these, never against a display name. Undefined where the app has no usernames.
   */
  username?: string | null;
  /** "dm" for a member's 1:1 chat with focal, whose `groupId` is its private scope (dmGroupId). Group when absent. */
  chatKind?: ChatKind;
}

export interface InboundReaction {
  kind: "reaction";
  eventId: string;
  groupId: string;
  /** The message reacted to. */
  messageId: string;
  handle: string;
  fallbackName: string;
  emoji: string;
  added: boolean;
  at: number;
  /** As on InboundMessage. */
  chatKind?: ChatKind;
}

export interface InboundMembership {
  kind: "membership";
  eventId: string;
  groupId: string;
  handle: string;
  fallbackName: string;
  joined: boolean;
  at: number;
}

/** A Telegram user opened focal's deep link: "/start <token>" in their own private chat with the bot. */
export interface InboundStart {
  kind: "start";
  eventId: string;
  /** The Telegram user who sent it, which is also their private chat with the bot. */
  handle: string;
  token: string;
  at: number;
}

export type InboundEvent = InboundMessage | InboundReaction | InboundMembership | InboundStart;

export interface SendOptions {
  /** Posts as a reply to (a thread reply on iMessage) this message. */
  replyTo?: string;
  /** Telegram refuses delivery if the reply target is unavailable. */
  requireReply?: boolean;
  /** Telegram only: the reply quotes these exact words of `replyTo`, a strict part of it. iMessage ignores it. */
  quote?: string;
  topicId?: number;
  /** An HTML card (Telegram only). */
  html?: boolean;
  /** A bare link, sent on its own so the app shows a rich preview. */
  link?: boolean;
  /** Optional dynamically generated PNG card to attach inline in chat (e.g. Photon iMessage). */
  imagePng?: Uint8Array;
}

export interface ChatTransport {
  /** Which chat app this is: a chat identity (handle) is only unique within one. */
  readonly app: ChatApp;
  /** The card is HTML on Telegram and plain text on iMessage. */
  readonly cardFormat: "html" | "text";
  readonly limits: {
    /** Messages per window, per group. */
    messages: number;
    windowMs: number;
    /** How often typing has to be sent again to stay visible. */
    typingRefreshMs: number;
  };
  /** Resolves to the posted message's ID. Throws ChatSendError. */
  send(groupId: string, text: string, options: SendOptions, signal: AbortSignal): Promise<string>;
  /** Best effort: some groups don't allow reactions. */
  react(groupId: string, messageId: string, emoji: string): Promise<void>;
  /** Best effort. */
  typing(groupId: string, topicId: number | undefined, signal: AbortSignal): Promise<void>;
  /**
   * One private message to a chat identity, never in a group: a 1:1 iMessage from focal's line, or
   * the private chat a Telegram user opened with the bot. Throws ChatSendError: `contactFirst` when
   * the handle has never messaged focal's line, which iMessage requires first.
   */
  direct?(handle: string, text: string): Promise<void>;
  /** Telegram's deep link that opens a private chat with the bot, carrying `token` as its start parameter. */
  startLink?(token: string): string;
}

/**
 * Whether an event came after focal posted a message, by the chat's own order. On Telegram that is
 * the message ID, which only grows within a chat (its timestamps are whole seconds). On iMessage it is
 * the member's sent time (messages.dev's sent_at) against when focal's send returned. Undefined when the order can't be told; then
 * nothing is matched.
 */
export function sentAfter(
  app: ChatApp, posted: { messageId: string; postedAt: number }, event: { messageId: string; at: number },
): boolean | undefined {
  if (app === "telegram") {
    const number = /^[1-9]\d{0,17}$/;
    if (!number.test(posted.messageId) || !number.test(event.messageId)) return undefined;
    const [card, call] = [BigInt(posted.messageId), BigInt(event.messageId)];
    return call === card ? undefined : call > card;
  }
  if (!Number.isFinite(posted.postedAt) || !Number.isFinite(event.at)) return undefined;
  return event.at === posted.postedAt ? undefined : event.at > posted.postedAt;
}

/**
 * A failed send. Ambiguous means it may have been posted, so it's never retried and its offer is kept.
 * `contactFirst`: refused because the recipient has never messaged focal's iMessage line.
 */
export class ChatSendError extends Error {
  readonly ambiguous: boolean;
  readonly contactFirst: boolean;

  constructor(ambiguous: boolean, { contactFirst = false }: { contactFirst?: boolean } = {}) {
    super(ambiguous ? "Chat send may have been posted" : "Chat send was refused");
    this.name = "ChatSendError";
    this.ambiguous = ambiguous;
    this.contactFirst = contactFirst && !ambiguous;
  }
}

/** The last four digits of a handle ("…1234"), until the member has a name. */
export function handleFallback(handle: string): string {
  const digits = handle.replace(/\D/g, "");
  return digits.length >= 4 ? `…${digits.slice(-4)}` : `…${handle.split("@", 1)[0]!.slice(-4)}`;
}

/** Whether a name is only a handle's digits (handleFallback): a member's own name never starts with "…". */
export const isHandleFallback = (name: string) => name.startsWith("…");
