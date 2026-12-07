// iMessage through Photon (@photon-ai/imessage-kit): reads Messages.app's local chat.db on macOS
// (requiring Full Disk Access) and sends through AppleScript. Plugs into the same ChatLoop as
// messages.dev (transport.ts) with real group messages, reply threading, 👍 tapback reactions,
// attachment handling (including the WAL attachment-join race), and 1:1 setup link DMs. A member's own 1:1 chat with
// Bluff's line is a DM (chatKind "dm"): every text in it is said to Bluff, under its private scope dm:imessage:<handle>.
import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ChatId, IMessageSDK } from "@photon-ai/imessage-kit";
import type { Attachment, Chat, DispatchEvents, Message, MessageQuery, Reaction, SendRequest } from "@photon-ai/imessage-kit";
import { ChatSendError, chatTarget, dmGroupId, handleFallback } from "../bot/transport.ts";
import type { ChatTransport, InboundEvent, InboundMedia } from "../bot/transport.ts";
import type { Tapback } from "./client.ts";
import { handle } from "./handle.ts";
import type { IMessageStorage } from "./storage.ts";
import { tapbacks } from "./transport.ts";

/** Narrow SDK surface used by Bluff, so tests can drive Photon without macOS chat.db or AppleScript. */
export interface PhotonSdk {
  send(request: SendRequest): Promise<void>;
  startWatching(events?: DispatchEvents): Promise<void>;
  stopWatching(): Promise<void> | void;
  listChats(query?: { chatId?: string; kind?: "group" | "dm"; limit?: number }): Promise<readonly Chat[]>;
  getMessages(query?: MessageQuery): Promise<readonly Message[]>;
  close(): Promise<void>;
}

export interface PhotonOptions {
  sdk?: PhotonSdk;
  storage: Pick<IMessageStorage, "acceptEvent" | "lineMessage" | "setGroup" | "verifiedGroup">;
  databasePath?: string;
  logger?: Pick<Console, "warn" | "info">;
  now?: () => number;
  /** Minimum delay between consecutive AppleScript sends. */
  lineSpacingMs?: number;
  /** How long send() waits for onFromMeMessage to supply chat.db's authoritative message GUID. */
  sendAckTimeoutMs?: number;
  /** Brief wait before re-querying chat.db when hasAttachments is set before the join row flushes. */
  attachmentRetryMs?: number;
}

const defaultLineSpacingMs = 1_000;
const defaultSendAckTimeoutMs = 5_000;
const defaultAttachmentRetryMs = 250;
const guidPrefix = /^(?:p:\d+\/|bp:)/;
const objectReplacement = /\uFFFC/g;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Strips Apple's part prefixes (p:0/<guid>, bp:<guid>) so reply and tapback targets match message.guid. */
export function normalizeGuid(raw: string): string {
  return raw.replace(guidPrefix, "");
}

/**
 * Group ID safe for Bluff's /g/:groupId URLs: Photon's coreIdentifier drops "iMessage;+;" / "any;+;"
 * so a group becomes "chat1234...", while Photon's raw chatId is kept separately for sending back.
 */
export function groupIdOf(chatId: string): string {
  return ChatId.fromUserInput(chatId).coreIdentifier;
}

/**
 * The group ID a Photon chat is under: a group's groupIdOf, or a 1:1 chat's private scope keyed by the member's handle
 * (dm:imessage:+15551234567). Undefined for a 1:1 chat whose handle can't be read.
 */
export function scopeOf(message: Pick<Message, "chatId" | "chatKind" | "participant">): string | undefined {
  if (!message.chatId) return undefined;
  if (message.chatKind === "group") return groupIdOf(message.chatId);
  if (message.chatKind !== "dm") return undefined;
  const member = parseParticipant(message.participant) ?? parseParticipant(groupIdOf(message.chatId));
  return member === undefined ? undefined : dmGroupId("imessage", member);
}

/** Strips Apple's inline attachment placeholder (\uFFFC) and outer whitespace. */
export function cleanMessageText(text: string | null | undefined): string {
  return (text ?? "").replace(objectReplacement, "").trim();
}

/** Expands a leading "~/" to the user's home directory. */
function expandHome(filePath: string): string {
  if (filePath === "~") return homedir();
  if (filePath.startsWith("~/")) return resolve(homedir(), filePath.slice(2));
  return filePath;
}

/** Converts Photon attachments with local files into Bluff's InboundMedia shape. */
export function toMedia(attachments: readonly Attachment[]): InboundMedia[] {
  return attachments.flatMap((attachment) => {
    if (!attachment.localPath || !attachment.mimeType) return [];
    return [{ url: pathToFileURL(expandHome(attachment.localPath)).href, mimeType: attachment.mimeType }];
  });
}

/** Maps a Photon Reaction (classic Tapback or custom emoji) to Bluff's emoji string, or undefined. */
export function reactionEmoji(reaction: Reaction): string | undefined {
  if (reaction.kind === "emoji") return reaction.emoji ?? undefined;
  if (Object.hasOwn(tapbacks, reaction.kind)) return tapbacks[reaction.kind as Tapback];
  return undefined;
}

/** Normalizes a chat.db participant handle into Bluff's lowercase phone/email handle, or undefined. */
export function parseParticipant(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const parsed = handle.safeParse(trimmed);
  if (parsed.success) return parsed.data;
  // Strip formatting spaces/hyphens/parens from phone handles stored by macOS.
  const compact = trimmed.replace(/[\s()-]/g, "");
  const retried = handle.safeParse(compact);
  return retried.success ? retried.data : undefined;
}

interface PendingSend {
  groupId: string;
  text: string;
  resolve: (messageId: string | undefined) => void;
}

export function createPhotonIMessage(options: PhotonOptions) {
  const {
    storage,
    logger = console,
    now = Date.now,
    lineSpacingMs = defaultLineSpacingMs,
    sendAckTimeoutMs = defaultSendAckTimeoutMs,
    attachmentRetryMs = defaultAttachmentRetryMs,
  } = options;
  const sdk: PhotonSdk = options.sdk ?? new IMessageSDK(
    options.databasePath ? { databasePath: options.databasePath } : undefined,
  );

  /** Bluff's clean groupId ("chat...") → Photon's raw chatId ("iMessage;+;chat...") for outbound sends. */
  const groupTargets = new Map<string, string>();
  const pendingSends: PendingSend[] = [];
  let nextSendAt = 0;
  let stopped = false;

  async function space(): Promise<void> {
    if (lineSpacingMs <= 0) return;
    const at = Math.max(now(), nextSendAt);
    nextSendAt = at + lineSpacingMs;
    const delayMs = at - now();
    if (delayMs > 0) await wait(delayMs);
  }

  function recordFromMe(message: Message): void {
    const groupId = scopeOf(message);
    if (groupId === undefined) return;
    const id = normalizeGuid(message.id);
    const sentAt = message.createdAt.getTime();
    storage.acceptEvent({
      eventId: `photon:fromme:${id}`,
      message: { messageId: id, guid: id, chatId: groupId, fromMe: true, sentAt },
    }, now());

    const body = cleanMessageText(message.text);
    const index = pendingSends.findIndex((pending) => pending.groupId === groupId && pending.text === body);
    if (index !== -1) {
      const [matched] = pendingSends.splice(index, 1);
      matched!.resolve(id);
    }
  }

  async function hydrateAttachments(message: Message): Promise<Message> {
    if (!message.hasAttachments || message.attachments.length > 0 || !message.chatId) return message;
    if (attachmentRetryMs > 0) await wait(attachmentRetryMs);
    try {
      const recent = await sdk.getMessages({ chatId: message.chatId, limit: 10 });
      return recent.find((candidate) => candidate.id === message.id) ?? message;
    } catch {
      return message;
    }
  }

  async function toInbound(raw: Message): Promise<InboundEvent | undefined> {
    if (raw.isFromMe || !raw.chatId || raw.hasError || raw.retractedAt !== null) return;
    const groupId = scopeOf(raw);
    if (groupId === undefined) return;
    const dm = raw.chatKind === "dm";
    const chatKind = dm ? { chatKind: "dm" as const } : {};
    groupTargets.set(groupId, raw.chatId);
    storage.setGroup(groupId, !dm, true);

    const sentAt = raw.createdAt.getTime();

    if (!dm && (raw.kind === "memberAdded" || raw.kind === "memberRemoved")) {
      const member = parseParticipant(raw.affectedParticipant);
      if (!member) return;
      const eventId = `photon:member:${normalizeGuid(raw.id)}`;
      if (!storage.acceptEvent({ eventId, memberHandle: member }, now())) return;
      return {
        kind: "membership",
        eventId,
        groupId,
        handle: member,
        fallbackName: handleFallback(member),
        joined: raw.kind === "memberAdded",
        at: sentAt,
      };
    }

    if (raw.isSystem) return;
    const sender = parseParticipant(raw.participant);
    if (!sender) return;

    if (raw.reaction) {
      const emoji = reactionEmoji(raw.reaction);
      const target = raw.reaction.targetMessageId ? normalizeGuid(raw.reaction.targetMessageId) : null;
      if (!emoji || !target) return;
      const added = !raw.reaction.isRemoved;
      const eventId = `photon:rxn:${normalizeGuid(raw.id)}:${added ? "added" : "removed"}`;
      if (!storage.acceptEvent({ eventId, memberHandle: sender }, now())) return;
      return {
        kind: "reaction",
        eventId,
        groupId,
        messageId: storage.lineMessage(target)?.messageId ?? target,
        handle: sender,
        fallbackName: handleFallback(sender),
        emoji,
        added,
        at: sentAt,
        ...chatKind,
      };
    }

    if (raw.kind !== "text") return;
    const message = await hydrateAttachments(raw);
    const id = normalizeGuid(message.id);
    const eventId = `photon:msg:${id}`;
    const text = cleanMessageText(message.text);
    const media = toMedia(message.attachments);
    if (!text && media.length === 0) return;

    const accepted = storage.acceptEvent({
      eventId,
      memberHandle: sender,
      message: { messageId: id, guid: id, chatId: groupId, fromMe: false, sentAt },
    }, now());
    if (!accepted) return;

    const rawReply = message.replyToMessageId ?? message.threadRootMessageId;
    const replyGuid = rawReply ? normalizeGuid(rawReply) : undefined;
    const parent = replyGuid === undefined ? undefined : storage.lineMessage(replyGuid);
    const replyTo = parent?.messageId ?? replyGuid;
    const original = text !== "" && !message.isForwarded && !message.isAudioMessage
      && !message.hasAttachments && media.length === 0;

    return {
      kind: "message",
      eventId,
      groupId,
      messageId: id,
      handle: sender,
      fallbackName: handleFallback(sender),
      text,
      media,
      original,
      at: sentAt,
      replyTo,
      // Everything in a 1:1 chat is said to focal (or to "bluff", the name it still answers to).
      directed: dm || /\b(?:focal|bluff)\b/i.test(text) || parent?.fromMe === true,
      directedText: text,
      ...chatKind,
    };
  }

  const transport: ChatTransport = {
    app: "imessage",
    cardFormat: "text",
    limits: { messages: 60, windowMs: 60_000, typingRefreshMs: 5_000 },
    async send(groupId, text, options, signal) {
      await space();
      if (signal.aborted || stopped) throw new ChatSendError(false);
      // A DM scope sends to its handle when this process hasn't seen the chat yet.
      const target = groupTargets.get(groupId) ?? chatTarget(groupId);
      const trimmed = cleanMessageText(text);

      let settle!: (messageId: string | undefined) => void;
      const pending: PendingSend = { groupId, text: trimmed, resolve: (id) => settle(id) };
      const ack = new Promise<string | undefined>((resolve) => {
        settle = resolve;
      });
      pendingSends.push(pending);

      let tempAttachment: string | undefined;
      try {
        if (options?.imagePng && options.imagePng.byteLength > 0) {
          tempAttachment = join(tmpdir(), `focal-card-${randomUUID()}.png`);
          await writeFile(tempAttachment, options.imagePng, { mode: 0o600 });
          await sdk.send({ to: target, text, attachments: [tempAttachment] });
        } else {
          await sdk.send({ to: target, text });
        }
      } catch {
        const index = pendingSends.indexOf(pending);
        if (index !== -1) pendingSends.splice(index, 1);
        throw new ChatSendError(false);
      } finally {
        if (tempAttachment) void unlink(tempAttachment).catch(() => {});
      }

      const timer = setTimeout(() => {
        const index = pendingSends.indexOf(pending);
        if (index !== -1) pendingSends.splice(index, 1);
        settle(undefined);
      }, sendAckTimeoutMs);
      const onAbort = () => {
        const index = pendingSends.indexOf(pending);
        if (index !== -1) pendingSends.splice(index, 1);
        settle(undefined);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        const confirmedId = await ack;
        if (confirmedId) return confirmedId;
        const fallbackId = `photon:sent:${randomUUID()}`;
        storage.acceptEvent({
          eventId: `photon:fromme:${fallbackId}`,
          message: { messageId: fallbackId, guid: fallbackId, chatId: groupId, fromMe: true, sentAt: now() },
        }, now());
        return fallbackId;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      }
    },
    async react() {
      // Local AppleScript cannot send native Tapbacks; inbound 👍 tapbacks are handled via chat.db.
    },
    async typing() {
      // Local AppleScript does not expose typing indicators.
    },
    async direct(recipient, text) {
      await space();
      if (stopped) throw new ChatSendError(false);
      try {
        await sdk.send({ to: recipient, text });
      } catch {
        throw new ChatSendError(false);
      }
    },
  };

  async function verifyGroup(groupId: string): Promise<boolean> {
    const known = storage.verifiedGroup(groupId);
    if (known !== undefined) return known;
    try {
      const target = groupTargets.get(groupId) ?? groupId;
      const chats = await sdk.listChats({ chatId: target, kind: "group", limit: 1 });
      const found = chats.some((chat) => groupIdOf(chat.chatId) === groupId && chat.kind === "group");
      if (found) {
        groupTargets.set(groupId, chats[0]!.chatId);
        storage.setGroup(groupId, true, true);
      }
      return found;
    } catch {
      return false;
    }
  }

  async function start(receive: (event: InboundEvent) => Promise<void>): Promise<void> {
    await sdk.startWatching({
      onGroupMessage: async (message) => {
        const event = await toInbound(message);
        if (event) await receive(event);
      },
      onDirectMessage: async (message) => {
        const event = await toInbound(message);
        if (event) await receive(event);
      },
      onFromMeMessage: (message) => {
        recordFromMe(message);
      },
      onError: (error) => {
        logger.warn(`Photon iMessage error: ${error.message}`);
      },
    });
  }

  async function stop(): Promise<void> {
    stopped = true;
    while (pendingSends.length) pendingSends.pop()!.resolve(undefined);
    await sdk.close();
  }

  return { transport, start, stop, verifyGroup, toInbound, recordFromMe };
}
