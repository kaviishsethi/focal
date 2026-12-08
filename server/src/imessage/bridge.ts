// Remote Photon iMessage bridge: lets a hosted server (e.g. Railway) delegate iMessage I/O to a
// Mac running `npm run photon:bridge -w server`. The Mac initiates all HTTPS requests using a shared
// bearer secret (`PHOTON_BRIDGE_SECRET`), so the Mac needs no open ports or tunnel.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { ChatSendError } from "../bot/transport.ts";
import type { ChatTransport, InboundEvent, SendOptions } from "../bot/transport.ts";
import { httpConfig } from "../http/config.ts";

export const photonBridgePrefix = "/api/photon-bridge/";

const POLL_HOLD_MS = 5_000;
const COMMAND_TIMEOUT_MS = 35_000;
const CONNECTED_TTL_MS = 15_000;

export type BridgeCommand =
  | {
    id: string;
    kind: "send";
    groupId: string;
    text: string;
    options: Omit<SendOptions, "imagePng"> & { imagePngBase64?: string };
  }
  | {
    id: string;
    kind: "direct";
    handle: string;
    text: string;
  }
  | {
    id: string;
    kind: "verifyGroup";
    groupId: string;
  };

const inboundMediaSchema = z.object({
  url: z.string(),
  mimeType: z.string(),
});

const inboundMessageSchema = z.object({
  kind: z.literal("message"),
  eventId: z.string().min(1),
  groupId: z.string().min(1),
  messageId: z.string().min(1),
  handle: z.string().min(1),
  fallbackName: z.string(),
  text: z.string(),
  media: z.array(inboundMediaSchema),
  original: z.boolean(),
  at: z.number().finite(),
  replyTo: z.string().optional(),
  topicId: z.number().int().optional(),
  directed: z.boolean(),
  directedText: z.string(),
  username: z.string().nullable().optional(),
  chatKind: z.enum(["group", "dm"]).optional(),
});

const inboundReactionSchema = z.object({
  kind: z.literal("reaction"),
  eventId: z.string().min(1),
  groupId: z.string().min(1),
  messageId: z.string().min(1),
  handle: z.string().min(1),
  fallbackName: z.string(),
  emoji: z.string().min(1),
  added: z.boolean(),
  at: z.number().finite(),
  chatKind: z.enum(["group", "dm"]).optional(),
});

const inboundMembershipSchema = z.object({
  kind: z.literal("membership"),
  eventId: z.string().min(1),
  groupId: z.string().min(1),
  handle: z.string().min(1),
  fallbackName: z.string(),
  joined: z.boolean(),
  at: z.number().finite(),
});

const eventBodySchema = z.object({
  event: z.discriminatedUnion("kind", [inboundMessageSchema, inboundReactionSchema, inboundMembershipSchema]),
});

const replyBodySchema = z.discriminatedUnion("ok", [
  z.object({
    id: z.string().min(1),
    ok: z.literal(true),
    messageId: z.string().optional(),
    verified: z.boolean().optional(),
  }),
  z.object({
    id: z.string().min(1),
    ok: z.literal(false),
    ambiguous: z.boolean().optional(),
    contactFirst: z.boolean().optional(),
  }),
]);

export type BridgeReply = z.infer<typeof replyBodySchema>;

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function authorized(request: IncomingMessage, secretHash: Buffer): boolean {
  const header = request.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const token = header.slice(7).trim();
  if (!token) return false;
  return timingSafeEqual(sha256(token), secretHash);
}

async function readJsonBody(request: IncomingMessage): Promise<unknown | undefined> {
  if (Number(request.headers["content-length"]) > httpConfig.maxBodyBytes) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > httpConfig.maxBodyBytes) return undefined;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": payload.byteLength,
    "cache-control": "no-store",
  });
  response.end(payload);
}

interface PendingCommand {
  kind: BridgeCommand["kind"];
  resolve: (reply: Extract<BridgeReply, { ok: true }>) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  dispatched: boolean;
}

export interface PhotonBridgeOptions {
  secret: string;
  logger?: Pick<Console, "info" | "warn">;
  pollHoldMs?: number;
  commandTimeoutMs?: number;
  connectedTtlMs?: number;
  now?: () => number;
}

export interface PhotonBridge {
  transport: ChatTransport;
  verifyGroup(groupId: string): Promise<boolean>;
  connected(): boolean;
  attach(receive: (event: InboundEvent) => Promise<void>): void;
  handleHttp(request: IncomingMessage, response: ServerResponse, path: string): Promise<void>;
  stop(): Promise<void>;
}

export function createPhotonBridge(options: PhotonBridgeOptions): PhotonBridge {
  const {
    secret,
    logger = console,
    pollHoldMs = POLL_HOLD_MS,
    commandTimeoutMs = COMMAND_TIMEOUT_MS,
    connectedTtlMs = CONNECTED_TTL_MS,
    now = Date.now,
  } = options;
  const secretHash = sha256(secret);

  let receiveHandler: ((event: InboundEvent) => Promise<void>) | undefined;
  let lastPollAt = 0;
  let stopped = false;

  const queue: BridgeCommand[] = [];
  const pending = new Map<string, PendingCommand>();
  const chatQueues = new Map<string, Promise<void>>();
  let waiter: { resolve: () => void; timer: ReturnType<typeof setTimeout> } | undefined;

  function connected(): boolean {
    return !stopped && lastPollAt > 0 && now() - lastPollAt <= connectedTtlMs;
  }

  function wakePoller(): void {
    if (!waiter) return;
    const current = waiter;
    waiter = undefined;
    clearTimeout(current.timer);
    current.resolve();
  }

  function enqueueChat(groupId: string, work: () => Promise<void>): void {
    const prev = chatQueues.get(groupId);
    const next = (prev ? prev.then(work, work) : work()).catch(() => {});
    const tracked = next.finally(() => {
      if (chatQueues.get(groupId) === tracked) chatQueues.delete(groupId);
    });
    chatQueues.set(groupId, tracked);
  }

  function dispatch(command: BridgeCommand, signal?: AbortSignal): Promise<Extract<BridgeReply, { ok: true }>> {
    if (stopped || signal?.aborted || (!connected() && !waiter)) {
      return Promise.reject(new ChatSendError(false));
    }
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        const entry = pending.get(command.id);
        if (!entry) return;
        pending.delete(command.id);
        clearTimeout(entry.timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        const entry = pending.get(command.id);
        if (!entry) return;
        const idx = queue.findIndex((c) => c.id === command.id);
        if (idx !== -1) queue.splice(idx, 1);
        cleanup();
        reject(new ChatSendError(entry.dispatched));
      };
      const timer = setTimeout(() => {
        const entry = pending.get(command.id);
        if (!entry) return;
        const idx = queue.findIndex((c) => c.id === command.id);
        if (idx !== -1) queue.splice(idx, 1);
        cleanup();
        reject(new ChatSendError(entry.dispatched));
      }, commandTimeoutMs);
      timer.unref();
      signal?.addEventListener("abort", onAbort, { once: true });
      pending.set(command.id, {
        kind: command.kind,
        resolve: (reply) => {
          cleanup();
          resolve(reply);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
        timer,
        dispatched: false,
      });
      queue.push(command);
      wakePoller();
    });
  }

  function drainCommands(): BridgeCommand[] {
    if (queue.length === 0) return [];
    const batch = queue.splice(0, queue.length);
    for (const cmd of batch) {
      const entry = pending.get(cmd.id);
      if (entry) entry.dispatched = true;
    }
    return batch;
  }

  const transport: ChatTransport = {
    app: "imessage",
    cardFormat: "text",
    limits: { messages: 60, windowMs: 60_000, typingRefreshMs: 5_000 },
    async send(groupId, text, sendOptions, signal) {
      const { imagePng, ...rest } = sendOptions ?? {};
      const reply = await dispatch({
        id: randomUUID(),
        kind: "send",
        groupId,
        text,
        options: {
          ...rest,
          ...(imagePng && imagePng.byteLength > 0 ? { imagePngBase64: Buffer.from(imagePng).toString("base64") } : {}),
        },
      }, signal);
      if (!reply.messageId) throw new ChatSendError(true);
      return reply.messageId;
    },
    async react() {
      // Local AppleScript cannot send native Tapbacks.
    },
    async typing() {
      // Local AppleScript does not expose typing indicators.
    },
    async direct(handle, text) {
      await dispatch({ id: randomUUID(), kind: "direct", handle, text });
    },
  };

  async function verifyGroup(groupId: string): Promise<boolean> {
    if (!connected() && !waiter) return false;
    try {
      const reply = await dispatch({ id: randomUUID(), kind: "verifyGroup", groupId });
      return Boolean(reply.verified);
    } catch {
      return false;
    }
  }

  async function handleHttp(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (!authorized(request, secretHash)) {
      response.writeHead(401).end();
      return;
    }
    const route = path.slice(photonBridgePrefix.length);

    if (request.method === "GET" && route === "poll") {
      const wasConnected = connected();
      lastPollAt = now();
      if (!wasConnected) logger.info("Photon Mac bridge connected");
      const immediate = drainCommands();
      if (immediate.length > 0 || stopped) {
        sendJson(response, 200, { commands: immediate });
        return;
      }
      // Replace any stale waiting poll with the newest connection.
      wakePoller();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (waiter?.resolve === finish) waiter = undefined;
          resolve();
        }, pollHoldMs);
        timer.unref();
        const finish = () => {
          clearTimeout(timer);
          request.off("close", onClose);
          resolve();
        };
        const onClose = () => {
          if (waiter?.resolve === finish) waiter = undefined;
          finish();
        };
        request.once("close", onClose);
        waiter = { resolve: finish, timer };
      });
      if (response.destroyed || response.writableEnded) return;
      lastPollAt = now();
      sendJson(response, 200, { commands: drainCommands() });
      return;
    }

    if (request.method === "POST" && route === "events") {
      let parsed: z.infer<typeof eventBodySchema>;
      try {
        const raw = await readJsonBody(request);
        if (raw === undefined) {
          response.writeHead(413, { Connection: "close" }).end();
          return;
        }
        parsed = eventBodySchema.parse(raw);
      } catch {
        response.writeHead(400).end();
        return;
      }
      lastPollAt = now();
      if (!receiveHandler || stopped) {
        response.writeHead(503).end();
        return;
      }
      const event = parsed.event as InboundEvent;
      const groupKey = "groupId" in event ? event.groupId : event.handle;
      const handler = receiveHandler;
      enqueueChat(groupKey, async () => {
        try {
          await handler(event);
        } catch {
          logger.warn("Photon bridge inbound event handling failed");
        }
      });
      sendJson(response, 202, { accepted: true });
      return;
    }

    if (request.method === "POST" && route === "reply") {
      let parsed: BridgeReply;
      try {
        const raw = await readJsonBody(request);
        if (raw === undefined) {
          response.writeHead(413, { Connection: "close" }).end();
          return;
        }
        parsed = replyBodySchema.parse(raw);
      } catch {
        response.writeHead(400).end();
        return;
      }
      const entry = pending.get(parsed.id);
      if (entry) {
        if (parsed.ok) {
          entry.resolve(parsed);
        } else {
          entry.reject(new ChatSendError(Boolean(parsed.ambiguous), { contactFirst: Boolean(parsed.contactFirst) }));
        }
      }
      sendJson(response, 200, { ok: true });
      return;
    }

    response.writeHead(404).end();
  }

  async function stop(): Promise<void> {
    stopped = true;
    wakePoller();
    for (const [id, entry] of [...pending.entries()]) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new ChatSendError(entry.dispatched));
    }
    queue.length = 0;
    if (chatQueues.size > 0) {
      await Promise.allSettled(chatQueues.values());
    }
  }

  return {
    transport,
    verifyGroup,
    connected,
    attach(receive) {
      receiveHandler = receive;
    },
    handleHttp,
    stop,
  };
}
