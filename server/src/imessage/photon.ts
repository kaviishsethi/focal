// iMessage through Photon (@photon-ai/imessage-kit): reads Messages.app's local chat.db on macOS
// (requiring Full Disk Access) and sends through AppleScript. Plugs into the same ChatLoop as
// messages.dev (transport.ts) with real group messages, reply threading, 👍 tapback reactions,
// attachment handling (including the WAL attachment-join race), and 1:1 setup link DMs. A member's own 1:1 chat with
// focal's line is a DM (chatKind "dm"): every text in it is said to focal, under its private scope dm:imessage:<handle>.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { ChatId, IMessageSDK } from "@photon-ai/imessage-kit";
import type { Attachment, Chat, DispatchEvents, Message, MessageQuery, Reaction, SendRequest } from "@photon-ai/imessage-kit";
import { ChatSendError, chatTarget, dmGroupId, handleFallback, isDmGroup } from "../bot/transport.ts";
import type { ChatTransport, InboundEvent, InboundMedia } from "../bot/transport.ts";
import type { Tapback } from "./client.ts";
import { handle } from "./handle.ts";
import type { IMessageStorage } from "./storage.ts";
import { tapbacks } from "./transport.ts";

/** Narrow SDK surface used by focal, so tests can drive Photon without macOS chat.db or AppleScript. */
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
  storage: Pick<IMessageStorage, "acceptEvent" | "lineMessage" | "setGroup" | "verifiedGroup">
    & Partial<Pick<IMessageStorage, "unacceptEvent" | "aliasMessageGuid" | "getState" | "setState" | "rawChatId" | "pruneInbox">>;
  databasePath?: string;
  logger?: Pick<Console, "warn" | "info">;
  now?: () => number;
  /** Minimum delay between consecutive AppleScript sends. */
  lineSpacingMs?: number;
  /** How long send() waits for onFromMeMessage to supply chat.db's authoritative message GUID. */
  sendAckTimeoutMs?: number;
  /** Brief wait before re-querying chat.db when hasAttachments is set before the join row flushes. */
  attachmentRetryMs?: number;
  /** Periodic catch-up poll interval (0 disables). Default 60s. */
  heartbeatMs?: number;
  /** Base backoff for watcher reconnect after an error. Default 2s. */
  reconnectBaseMs?: number;
}

const defaultLineSpacingMs = 1_000;
const defaultSendAckTimeoutMs = 5_000;
const defaultAttachmentRetryMs = 250;
const defaultHeartbeatMs = 1_500;
const defaultReconnectBaseMs = 2_000;
const maxReconnectMs = 30_000;
const pruneIntervalMs = 60 * 60_000;
const fallbackEchoWindowMs = 60_000;
const imageBubbleWindowMs = 15_000;
const checkpointKey = "photon:checkpoint";
const guidPrefix = /^(?:p:\d+\/|bp:)/;
const objectReplacement = /\uFFFC/g;
const execFileAsync = promisify(execFile);
const messagesNotRunningError = /messages app is not running/i;
const messagesLaunchWaitMs = 2_200;
const contactFirstError = /recipient not found|can't get buddy|can't send|not registered/i;
const preSendError = /recipient not found|can't get buddy|can't send|not registered|not running|closed/i;
const directedAddress = /(?:^|[\s,:(])@focal\w*\b|^\s*(?:hey\s+)?focal(?:[\s,:!?]|$)|\bfocal\s+(?:that|this)\b|,\s*focal[?!.\s]*$/i;

const compactText = (text: string) => text.replace(/\s+/g, " ").trim();

function matchesPendingText(pendingText: string, body: string): boolean {
  if (pendingText === body) return true;
  const a = compactText(pendingText);
  const b = compactText(body);
  if (a === b) return true;
  // Messages.app can split a trailing URL into a separate link-preview bubble.
  const firstLine = compactText(pendingText.split("\n")[0] ?? "");
  return firstLine.length >= 4 && b === firstLine;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Strips phone numbers and email addresses before writing SDK/AppleScript errors to local logs. */
function redactPii(text: string): string {
  return text
    .replace(/\+?\d[\d\s()-]{6,}\d/g, "<phone>")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "<email>");
}

/**
 * Rewrites SELECT-list references to columns absent on older macOS chat.db schemas (e.g. macOS 15 Sequoia lacks
 * macOS 26's `message.ck_chat_id`) into `NULL AS <alias>`, leaving queries on macOS 26 untouched.
 */
export function rewriteMissingColumns(sql: string, tableColumns: Readonly<Record<string, ReadonlySet<string>>>): string {
  return sql.replace(
    /\b(message|chat|attachment)\.([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+[Aa][Ss]\s+([a-zA-Z_][a-zA-Z0-9_]*))?/g,
    (full, table: string, col: string, alias: string | undefined) => {
      if (col.toLowerCase() === "rowid") return full;
      const cols = tableColumns[table];
      if (!cols || cols.has(col)) return full;
      return `NULL AS ${alias ?? col}`;
    },
  );
}

/** Adapts @photon-ai/imessage-kit v3's macOS 26 SQL queries to the actual local chat.db columns (macOS 15+). */
function adaptMacOsSchema(sdk: PhotonSdk, logger: Pick<Console, "warn" | "info">): void {
  const internal = sdk as unknown as {
    database?: {
      exec?: (sql: string, params?: unknown[]) => Record<string, unknown>[];
      queries?: Record<string, (...args: unknown[]) => { sql: string; params: unknown[] }>;
    };
  };
  const db = internal.database;
  if (!db?.exec || !db.queries) return;
  try {
    const tableColumns: Record<string, Set<string>> = {};
    for (const table of ["message", "chat", "attachment"] as const) {
      const rows = db.exec(`PRAGMA table_info(${table})`);
      tableColumns[table] = new Set(rows.map((row) => String(row.name)));
    }
    const base = db.queries;
    const wrap = (name: string) => {
      const fn = base[name];
      if (typeof fn !== "function") return undefined;
      return (...args: unknown[]) => {
        const built = fn.apply(base, args);
        return { ...built, sql: rewriteMissingColumns(built.sql, tableColumns) };
      };
    };
    db.queries = {
      ...base,
      ...(wrap("buildMessageQuery") ? { buildMessageQuery: wrap("buildMessageQuery")! } : {}),
      ...(wrap("buildChatQuery") ? { buildChatQuery: wrap("buildChatQuery")! } : {}),
      ...(wrap("buildAttachmentQuery") ? { buildAttachmentQuery: wrap("buildAttachmentQuery")! } : {}),
    };
  } catch {
    logger.warn("Photon chat.db schema probe skipped");
  }
}

/** Strips Apple's part prefixes (p:0/<guid>, bp:<guid>) so reply and tapback targets match message.guid. */
export function normalizeGuid(raw: string): string {
  return raw.replace(guidPrefix, "");
}

/**
 * Group ID safe for focal's /g/:groupId URLs: Photon's coreIdentifier drops "iMessage;+;" / "any;+;"
 * so a group becomes "chat1234...", while Photon's raw chatId is kept separately for sending back.
 */
export function groupIdOf(chatId: string): string {
  return ChatId.fromUserInput(chatId).coreIdentifier;
}

/**
 * The group ID a Photon chat is under: a group's groupIdOf, or a 1:1 chat's private scope keyed by the member's handle
 * (dm:imessage:+15551234567). Undefined for a 1:1 chat whose handle can't be read.
 * On outgoing (`isFromMe`) DM echoes, chat.db can report `participant` as focal's own iMessage account, so always
 * derive the DM scope from `chatId` (the recipient's chat identifier) rather than `participant`.
 */
export function scopeOf(message: Pick<Message, "chatId" | "chatKind" | "participant"> & { isFromMe?: boolean }): string | undefined {
  if (!message.chatId) return undefined;
  if (message.chatKind === "group") return groupIdOf(message.chatId);
  if (message.chatKind !== "dm") return undefined;
  const fromChat = parseParticipant(groupIdOf(message.chatId));
  const member = message.isFromMe ? fromChat : parseParticipant(message.participant) ?? fromChat;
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

/** Converts Photon attachments with local files into focal's InboundMedia shape. */
export function toMedia(attachments: readonly Attachment[]): InboundMedia[] {
  return attachments.flatMap((attachment) => {
    if (!attachment.localPath || !attachment.mimeType) return [];
    return [{ url: pathToFileURL(expandHome(attachment.localPath)).href, mimeType: attachment.mimeType }];
  });
}

/** Maps a Photon Reaction (classic Tapback or custom emoji) to focal's emoji string, or undefined. */
export function reactionEmoji(reaction: Reaction): string | undefined {
  if (reaction.kind === "emoji") return reaction.emoji ?? undefined;
  if (Object.hasOwn(tapbacks, reaction.kind)) return tapbacks[reaction.kind as Tapback];
  return undefined;
}

/** Normalizes a chat.db participant handle into focal's lowercase phone/email handle, or undefined. */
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
  hasImage: boolean;
  resolvedId?: string;
  resolve: (messageId: string | undefined) => void;
}

interface RecentFallback {
  groupId: string;
  text: string;
  messageId: string;
  sentAt: number;
}

interface RecentImageSend {
  groupId: string;
  messageId: string;
  sentAt: number;
}

export function createPhotonIMessage(options: PhotonOptions) {
  const {
    storage,
    logger = console,
    now = Date.now,
    lineSpacingMs = defaultLineSpacingMs,
    sendAckTimeoutMs = defaultSendAckTimeoutMs,
    attachmentRetryMs = defaultAttachmentRetryMs,
    heartbeatMs = defaultHeartbeatMs,
    reconnectBaseMs = defaultReconnectBaseMs,
  } = options;
  const sdk: PhotonSdk = options.sdk ?? new IMessageSDK({
    maxConcurrentSends: 1,
    ...(options.databasePath ? { databasePath: options.databasePath } : {}),
  });
  if (!options.sdk) adaptMacOsSchema(sdk, logger);

  /** focal's clean groupId ("chat...") → Photon's raw chatId ("iMessage;+;chat...") for outbound sends. */
  const groupTargets = new Map<string, string>();
  const pendingSends: PendingSend[] = [];
  const recentFallbacks: RecentFallback[] = [];
  const recentImageSends: RecentImageSend[] = [];
  /** Per-chat FIFO execution queues so slow LLM/on-chain calls never block other chats or onFromMeMessage echoes. */
  const chatQueues = new Map<string, Promise<void>>();
  let nextSendAt = 0;
  let stopped = false;
  let activeReceive: ((event: InboundEvent) => Promise<void>) | undefined;
  let lastCheckpoint = Number(storage.getState?.(checkpointKey) ?? 0) || 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectAttempts = 0;
  let reconnecting = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let pruneTimer: ReturnType<typeof setInterval> | undefined;
  let catchingUp = false;

  const autoLaunchMessages = !options.sdk && process.platform === "darwin";

  async function launchMessagesApp(): Promise<boolean> {
    if (!autoLaunchMessages) return false;
    try {
      await execFileAsync("open", ["-g", "-a", "Messages"], { timeout: 5_000 });
      return true;
    } catch {
      return false;
    }
  }

  async function sendWithAutoLaunch(request: SendRequest): Promise<void> {
    try {
      await sdk.send(request);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "";
      if (autoLaunchMessages && messagesNotRunningError.test(msg) && await launchMessagesApp()) {
        await wait(messagesLaunchWaitMs);
        await sdk.send(request);
        return;
      }
      throw error;
    }
  }

  async function space(): Promise<void> {
    if (lineSpacingMs <= 0) return;
    const at = Math.max(now(), nextSendAt);
    nextSendAt = at + lineSpacingMs;
    const delayMs = at - now();
    if (delayMs > 0) await wait(delayMs);
  }

  function advanceCheckpoint(at: number): void {
    if (!Number.isFinite(at) || at <= lastCheckpoint) return;
    lastCheckpoint = at;
    try {
      storage.setState?.(checkpointKey, String(at));
    } catch {
      // Best effort.
    }
  }

  function pruneRecent(at: number): void {
    while (recentFallbacks.length && at - recentFallbacks[0]!.sentAt > fallbackEchoWindowMs) recentFallbacks.shift();
    while (recentImageSends.length && at - recentImageSends[0]!.sentAt > imageBubbleWindowMs) recentImageSends.shift();
  }

  function recordFromMe(message: Message): void {
    const groupId = scopeOf(message);
    if (groupId === undefined) return;
    const id = normalizeGuid(message.id);
    const sentAt = message.createdAt.getTime();
    const at = now();
    pruneRecent(at);
    const body = cleanMessageText(message.text);

    // 1. Companion attachment bubble for a recent image card send: alias its GUID onto the card's message_id.
    if (message.hasAttachments && body === "") {
      const imgIndex = recentImageSends.findIndex((item) => item.groupId === groupId);
      if (imgIndex !== -1) {
        const [img] = recentImageSends.splice(imgIndex, 1);
        storage.aliasMessageGuid?.(id, img!.messageId, at);
        return;
      }
    }

    // 2. Active pending send waiting for its chat.db GUID (exact first, then whitespace/first-line match).
    let index = pendingSends.findIndex((pending) => pending.groupId === groupId && pending.text === body);
    if (index === -1) {
      const groupPending = pendingSends.filter((pending) => pending.groupId === groupId);
      const match = pendingSends.findIndex((pending) => pending.groupId === groupId && matchesPendingText(pending.text, body));
      if (match !== -1) index = match;
      else if (groupPending.length === 1 && body.length > 0 && compactText(groupPending[0]!.text).startsWith(compactText(body))) {
        index = pendingSends.indexOf(groupPending[0]!);
      } else if (message.chatKind === "dm" && body.length > 0) {
        // On some macOS Messages setups, isFromMe DM echoes carry the local account handle in chatId instead of the recipient's.
        const dmMatch = pendingSends.findIndex((pending) => isDmGroup(pending.groupId) && matchesPendingText(pending.text, body));
        if (dmMatch !== -1) index = dmMatch;
      }
    }
    if (index !== -1) {
      const [matched] = pendingSends.splice(index, 1);
      const resolvedGroupId = matched!.groupId;
      matched!.resolvedId = id;
      storage.acceptEvent({
        eventId: `photon:fromme:${id}`,
        message: { messageId: id, guid: id, chatId: resolvedGroupId, fromMe: true, sentAt },
      }, at);
      if (matched!.hasImage) recentImageSends.push({ groupId: resolvedGroupId, messageId: id, sentAt: at });
      matched!.resolve(id);
      return;
    }

    // 3. Late echo for a send that fell back to photon:sent:<uuid>: alias the real Apple GUID onto the fallback ID.
    let fbIndex = recentFallbacks.findIndex((item) => item.groupId === groupId && matchesPendingText(item.text, body));
    if (fbIndex === -1 && message.chatKind === "dm" && body.length > 0) {
      fbIndex = recentFallbacks.findIndex((item) => isDmGroup(item.groupId) && matchesPendingText(item.text, body));
    }
    if (fbIndex !== -1) {
      const [fb] = recentFallbacks.splice(fbIndex, 1);
      storage.aliasMessageGuid?.(id, fb!.messageId, at);
      return;
    }

    storage.acceptEvent({
      eventId: `photon:fromme:${id}`,
      message: { messageId: id, guid: id, chatId: groupId, fromMe: true, sentAt },
    }, at);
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
    if (!raw.chatId || raw.hasError || raw.retractedAt !== null || raw.isSpam) return;
    const groupId = scopeOf(raw);
    if (groupId === undefined) return;
    const dm = raw.chatKind === "dm";
    const chatKind = dm ? { chatKind: "dm" as const } : {};
    if (groupTargets.size >= 5_000 && !groupTargets.has(groupId)) {
      const oldest = groupTargets.keys().next().value;
      if (oldest !== undefined) groupTargets.delete(oldest);
    }
    groupTargets.set(groupId, raw.chatId);
    storage.setGroup(groupId, !dm, true, raw.chatId);

    const sentAt = raw.createdAt.getTime();

    // Allow group membership updates even when initiated from this Mac (isFromMe=true).
    if (!dm && (raw.kind === "memberAdded" || raw.kind === "memberRemoved" || (raw.kind === "groupAction" && raw.affectedParticipant))) {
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

    if (raw.isFromMe) return;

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

    // Apple's `message.reply_to_guid` (`replyToMessageId`) is populated on ordinary sequential messages in macOS chat.db;
    // only `message.thread_originator_guid` (`threadRootMessageId`) indicates an explicit inline reply.
    const rawReply = message.threadRootMessageId;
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
      // Everything in a 1:1 chat is said to focal; in groups, require direct address or reply to focal.
      directed: dm || directedAddress.test(text) || parent?.fromMe === true,
      directedText: text,
      ...chatKind,
    };
  }

  function enqueueChat(groupId: string, work: () => Promise<void>): void {
    const prev = chatQueues.get(groupId);
    const next = (prev ? prev.then(work, work) : work()).catch(() => {});
    const tracked = next.finally(() => {
      if (chatQueues.get(groupId) === tracked) chatQueues.delete(groupId);
    });
    chatQueues.set(groupId, tracked);
  }

  async function deliverInbound(event: InboundEvent, receive: (event: InboundEvent) => Promise<void>): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (stopped) {
        storage.unacceptEvent?.(event.eventId);
        return;
      }
      try {
        await receive(event);
        advanceCheckpoint(event.at);
        return;
      } catch (error) {
        if (stopped) {
          storage.unacceptEvent?.(event.eventId);
          return;
        }
        if (attempt < 2) {
          await wait(300 * (attempt + 1));
          continue;
        }
        storage.unacceptEvent?.(event.eventId);
        const msg = error instanceof Error ? redactPii(error.message) : "unknown error";
        logger.warn(`Photon inbound handling failed: ${msg}`);
      }
    }
  }

  async function dispatchMessage(raw: Message, receive: (event: InboundEvent) => Promise<void>): Promise<void> {
    if (stopped) return;
    const event = await toInbound(raw);
    if (!event || stopped) return;
    const queueKey = "groupId" in event ? event.groupId : event.handle;
    enqueueChat(queueKey, () => deliverInbound(event, receive));
  }

  async function catchUp(receive: (event: InboundEvent) => Promise<void>): Promise<void> {
    if (stopped || catchingUp || lastCheckpoint <= 0) return;
    catchingUp = true;
    try {
      const since = new Date(Math.max(0, lastCheckpoint - 5_000));
      const missed = await sdk.getMessages({ since, limit: 200 });
      const ordered = [...missed].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      for (const message of ordered) {
        if (stopped) return;
        if (message.isFromMe) recordFromMe(message);
        else await dispatchMessage(message, receive);
      }
    } catch {
      // Best-effort catch-up; next heartbeat or live watcher will retry.
    } finally {
      catchingUp = false;
    }
  }

  function scheduleReconnect(): void {
    if (stopped || reconnecting || !activeReceive) return;
    reconnecting = true;
    const delay = Math.min(maxReconnectMs, reconnectBaseMs * 2 ** Math.min(reconnectAttempts++, 4));
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = undefined;
      if (stopped || !activeReceive) {
        reconnecting = false;
        return;
      }
      try {
        await sdk.stopWatching();
      } catch {
        // Ignore stop errors before restart.
      }
      try {
        await attachWatcher(activeReceive);
        reconnectAttempts = 0;
        reconnecting = false;
        void catchUp(activeReceive);
      } catch (error) {
        reconnecting = false;
        const msg = error instanceof Error ? redactPii(error.message) : "unknown error";
        logger.warn(`Photon reconnect failed: ${msg}`);
        scheduleReconnect();
      }
    }, delay);
    reconnectTimer.unref();
  }

  async function attachWatcher(receive: (event: InboundEvent) => Promise<void>): Promise<void> {
    await sdk.startWatching({
      onGroupMessage: (message) => dispatchMessage(message, receive),
      onDirectMessage: (message) => dispatchMessage(message, receive),
      onFromMeMessage: (message) => {
        if (message.chatKind === "group" && (message.kind === "memberAdded" || message.kind === "memberRemoved" || (message.kind === "groupAction" && message.affectedParticipant))) {
          void dispatchMessage(message, receive);
          return;
        }
        recordFromMe(message);
      },
      onError: (error) => {
        logger.warn(`Photon iMessage error: ${redactPii(error.message)}`);
        scheduleReconnect();
      },
    });
  }

  const transport: ChatTransport = {
    app: "imessage",
    cardFormat: "text",
    limits: { messages: 60, windowMs: 60_000, typingRefreshMs: 5_000 },
    async send(groupId, text, options, signal) {
      await space();
      if (signal.aborted || stopped) throw new ChatSendError(false);
      // Use persisted raw chatId across restarts, or fall back to DM handle / clean groupId.
      const target = groupTargets.get(groupId) ?? storage.rawChatId?.(groupId) ?? chatTarget(groupId);
      const trimmed = cleanMessageText(text);
      const hasImage = Boolean(options?.imagePng && options.imagePng.byteLength > 0);

      let settle!: (messageId: string | undefined) => void;
      const pending: PendingSend = { groupId, text: trimmed, hasImage, resolve: (id) => settle(id) };
      const ack = new Promise<string | undefined>((resolve) => {
        settle = resolve;
      });
      pendingSends.push(pending);

      let tempAttachment: string | undefined;
      try {
        if (hasImage && options?.imagePng) {
          tempAttachment = join(tmpdir(), `focal-card-${randomUUID()}.png`);
          await writeFile(tempAttachment, options.imagePng, { mode: 0o600 });
          await sendWithAutoLaunch({ to: target, text, attachments: [tempAttachment] });
        } else {
          await sendWithAutoLaunch({ to: target, text });
        }
      } catch (error) {
        const index = pendingSends.indexOf(pending);
        if (index !== -1) pendingSends.splice(index, 1);
        // If Messages.app already wrote our outgoing row despite AppleScript throwing, treat the send as succeeded.
        if (pending.resolvedId) return pending.resolvedId;
        const msg = error instanceof Error ? error.message : "";
        logger.warn(`Photon iMessage send failed: ${redactPii(msg) || "unknown error"}`);
        const definitelyNotSent = stopped || preSendError.test(msg);
        throw new ChatSendError(!definitelyNotSent, { contactFirst: contactFirstError.test(msg) });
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
        const at = now();
        const fallbackId = `photon:sent:${randomUUID()}`;
        storage.acceptEvent({
          eventId: `photon:fromme:${fallbackId}`,
          message: { messageId: fallbackId, guid: fallbackId, chatId: groupId, fromMe: true, sentAt: at },
        }, at);
        recentFallbacks.push({ groupId, text: trimmed, messageId: fallbackId, sentAt: at });
        if (hasImage) recentImageSends.push({ groupId, messageId: fallbackId, sentAt: at });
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
        await sendWithAutoLaunch({ to: recipient, text });
      } catch (error) {
        const msg = error instanceof Error ? error.message : "";
        logger.warn(`Photon iMessage direct send failed: ${redactPii(msg) || "unknown error"}`);
        const contactFirst = contactFirstError.test(msg);
        const definitelyNotSent = stopped || preSendError.test(msg);
        throw new ChatSendError(!definitelyNotSent, { contactFirst });
      }
    },
  };

  async function verifyGroup(groupId: string): Promise<boolean> {
    const known = storage.verifiedGroup(groupId);
    if (known !== undefined) return known;
    try {
      const target = groupTargets.get(groupId) ?? storage.rawChatId?.(groupId) ?? groupId;
      const chats = await sdk.listChats({ chatId: target, kind: "group", limit: 1 });
      const found = chats.some((chat) => groupIdOf(chat.chatId) === groupId && chat.kind === "group");
      if (found) {
        groupTargets.set(groupId, chats[0]!.chatId);
        storage.setGroup(groupId, true, true, chats[0]!.chatId);
      }
      return found;
    } catch {
      return false;
    }
  }

  async function start(receive: (event: InboundEvent) => Promise<void>): Promise<void> {
    activeReceive = receive;
    void launchMessagesApp();
    await attachWatcher(receive);
    void catchUp(receive);
    if (heartbeatMs > 0) {
      heartbeatTimer = setInterval(() => {
        if (activeReceive) void catchUp(activeReceive);
      }, heartbeatMs);
      heartbeatTimer.unref();
    }
    if (storage.pruneInbox) {
      pruneTimer = setInterval(() => {
        try {
          storage.pruneInbox?.(now());
        } catch {
          logger.warn("Photon iMessage storage prune failed");
        }
      }, pruneIntervalMs);
      pruneTimer.unref();
    }
  }

  async function stop(): Promise<void> {
    stopped = true;
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
    clearInterval(pruneTimer);
    pruneTimer = undefined;
    while (pendingSends.length) pendingSends.pop()!.resolve(undefined);
    try {
      await sdk.stopWatching();
    } catch {
      // Ignore stop errors during shutdown.
    }
    if (chatQueues.size > 0) {
      await Promise.race([Promise.allSettled(chatQueues.values()), wait(5_000)]);
    }
    await sdk.close();
  }

  return { transport, start, stop, verifyGroup, toInbound, recordFromMe };
}
