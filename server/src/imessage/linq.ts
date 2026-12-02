import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { handle, phoneHandle } from "./handle.ts";
import type { IMessageStorage } from "./storage.ts";

const baseUrl = "https://api.linqapp.com/api/partner/v3";
const requestTimeoutMs = 10_000;
const maxRateRetries = 3;

export interface ChatRoute {
  chatId: string;
  from: string;
  to: readonly string[];
}

export interface ReplyTo {
  messageId: string;
  partIndex?: number;
}

export type Reaction =
  | { type: "love" | "like" | "dislike" | "laugh" | "emphasize" | "question" }
  | { type: "custom"; emoji: string };

export interface SentMessage {
  chatId: string;
  messageId: string;
}

type MessagePart = { type: "text" | "link"; value: string } | { type: "media"; url: string };

const id = z.guid();
const recipients = z.array(handle).min(1).max(31);
const messageId = z.object({ id });
const sent = z.object({ chat_id: id, message: messageId });
const created = z.object({ chat: z.object({ id, message: messageId }) });
const accepted = z.object({ status: z.string(), trace_id: z.string().optional() });
const errorResponse = z.object({
  error: z.object({ code: z.number().optional(), retry_after: z.number().nonnegative().optional() }),
});

export class LinqError extends Error {
  readonly status?: number;
  readonly code?: number;
  readonly ambiguous: boolean;
  readonly retryAfterMs?: number;

  constructor(message: string, { status, code, ambiguous = false, retryAfterMs }: {
    status?: number;
    code?: number;
    ambiguous?: boolean;
    retryAfterMs?: number;
  } = {}) {
    super(message);
    this.name = "LinqError";
    this.status = status;
    this.code = code;
    this.ambiguous = ambiguous;
    this.retryAfterMs = retryAfterMs;
  }
}

function retryDelay(header: string | null, bodySeconds: number | undefined, attempt: number): number {
  if (header && /^\d+$/.test(header)) {
    const seconds = Number(header);
    if (Number.isSafeInteger(seconds * 1_000)) return seconds * 1_000;
  } else if (header) {
    const until = Date.parse(header);
    if (Number.isFinite(until)) return Math.max(0, until - Date.now());
  }
  return bodySeconds === undefined ? 1_000 * 2 ** attempt : bodySeconds * 1_000;
}

export class LinqClient {
  readonly #token: string;
  private readonly storage: IMessageStorage;
  private readonly fetch: typeof fetch;

  constructor(storage: IMessageStorage, request: typeof fetch = fetch) {
    const token = process.env.LINQ_API_TOKEN;
    if (!token?.trim()) throw new LinqError("LINQ_API_TOKEN is required");
    this.#token = token;
    this.storage = storage;
    this.fetch = request;
  }

  sendText(chat: ChatRoute, text: string, replyTo?: ReplyTo): Promise<SentMessage> {
    return this.send(chat, { type: "text", value: text }, replyTo);
  }

  sendMedia(chat: ChatRoute, url: string): Promise<SentMessage> {
    return this.send(chat, { type: "media", url });
  }

  sendLink(chat: ChatRoute, url: string): Promise<SentMessage> {
    return this.send(chat, { type: "link", value: url });
  }

  async createChat(from: string, to: readonly string[], text: string): Promise<SentMessage> {
    const routing = this.route(from, to);
    const result = await this.request("POST", "/chats",
      { ...routing, message: { parts: [{ type: "text", value: text }] } }, created, routing);
    return { chatId: result.chat.id, messageId: result.chat.message.id };
  }

  addParticipant(chatId: string, participantHandle: string): Promise<z.output<typeof accepted>> {
    return this.request("POST", `/chats/${id.parse(chatId)}/participants`,
      { handle: handle.parse(participantHandle) }, accepted);
  }

  addReaction(messageId: string, reaction: Reaction, partIndex?: number): Promise<z.output<typeof accepted>> {
    return this.react("add", messageId, reaction, partIndex);
  }

  removeReaction(messageId: string, reaction: Reaction, partIndex?: number): Promise<z.output<typeof accepted>> {
    return this.react("remove", messageId, reaction, partIndex);
  }

  startTyping(chatId: string): Promise<void> {
    return this.request("POST", `/chats/${id.parse(chatId)}/typing`, undefined, z.undefined());
  }

  stopTyping(chatId: string): Promise<void> {
    return this.request("DELETE", `/chats/${id.parse(chatId)}/typing`, undefined, z.undefined());
  }

  async editMessage(message: string, text: string, partIndex = 0): Promise<string | undefined> {
    const result = await this.request("PATCH", `/messages/${id.parse(message)}`,
      { text, part_index: partIndex }, messageId.optional());
    return result?.id;
  }

  private async send(chat: ChatRoute, part: MessagePart, replyTo?: ReplyTo): Promise<SentMessage> {
    const result = await this.request("POST", `/chats/${id.parse(chat.chatId)}/messages`, {
      message: {
        parts: [part],
        reply_to: replyTo && { message_id: id.parse(replyTo.messageId), part_index: replyTo.partIndex },
      },
    }, sent, this.route(chat.from, chat.to));
    return { chatId: result.chat_id, messageId: result.message.id };
  }

  private react(operation: "add" | "remove", message: string, reaction: Reaction, partIndex?: number) {
    return this.request("POST", `/messages/${id.parse(message)}/reactions`, {
      operation,
      type: reaction.type,
      custom_emoji: reaction.type === "custom" ? reaction.emoji : undefined,
      part_index: partIndex,
    }, accepted);
  }

  private route(from: string, to: readonly string[]) {
    return { from: phoneHandle.parse(from), to: [...new Set(recipients.parse(to))] };
  }

  private async request<Output>(
    method: string, path: string, body: object | undefined, schema: z.ZodType<Output>,
    route?: { from: string; to: readonly string[] },
  ): Promise<Output> {
    const headers = {
      Authorization: `Bearer ${this.#token}`,
      ...(body && { "Content-Type": "application/json" }),
    };
    const payload = body && JSON.stringify(body);
    for (let attempt = 0; ; attempt++) {
      const now = Date.now();
      const reservation = route && this.storage.reserveSend(route.from, route.to, now);
      if (reservation && "retryAt" in reservation) {
        throw new LinqError("Linq message limit reached", { retryAfterMs: reservation.retryAt - now });
      }

      let response: Response;
      try {
        response = await this.fetch(baseUrl + path, {
          method, headers, body: payload, redirect: "error", signal: AbortSignal.timeout(requestTimeoutMs),
        });
      } catch {
        throw new LinqError("Linq request failed before a response was received", { ambiguous: true });
      }

      if (response.ok) {
        try {
          return schema.parse(response.status === 204 ? undefined : await response.json());
        } catch {
          throw new LinqError("Linq returned an unreadable success response", {
            status: response.status, ambiguous: true,
          });
        }
      }

      const details = errorResponse.safeParse(await response.json().catch(() => undefined)).data?.error;
      const { status } = response;
      const code = details?.code;
      const ambiguous = status === 408 || status >= 500 || code === 4006 || code === 3005;
      if (reservation && !ambiguous) this.storage.releaseSend(reservation.id);

      if (status === 429 && !ambiguous) {
        const retryAfterMs = retryDelay(response.headers.get("Retry-After"), details?.retry_after, attempt);
        if (attempt < maxRateRetries && retryAfterMs <= 2_147_483_647) {
          await wait(retryAfterMs);
          continue;
        }
        throw new LinqError("Linq rate limited the request", { status, code, retryAfterMs });
      }
      throw new LinqError("Linq rejected the request", { status, code, ambiguous });
    }
  }
}
