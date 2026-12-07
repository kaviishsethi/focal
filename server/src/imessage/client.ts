// messages.dev's REST API, the parts focal uses. Writes are asynchronous: a send or a reaction returns
// an obx_ outbox item, and the message it becomes arrives later as message.sent (transport.ts waits
// for it). Every request counts against the key's 1,000 an hour, and the line sends at most one
// message (or tapback) a second.
import { z } from "zod";
import type { IMessageStorage } from "./storage.ts";

const baseUrl = "https://api.messages.dev/v1";
const requestTimeoutMs = 10_000;
const maxRateRetries = 3;
/** A 429 asking for a longer wait than this is a refusal, not something a send waits out. */
const maxRetryAfterMs = 60_000;
/** messages.dev's per-line guidance: one message a second. */
const lineSpacingMs = 1_000;
/** Requests in the hour that typing leaves for sends and reactions. */
const typingReserve = 100;

export const tapbackTypes = ["love", "like", "dislike", "laugh", "emphasize", "question"] as const;
export type Tapback = (typeof tapbackTypes)[number];

const outboxId = z.string().regex(/^obx_[A-Za-z0-9_-]+$/);
const pending = z.object({ id: outboxId });
const outboxItem = z.object({ status: z.enum(["pending", "claimed", "sent", "failed"]) });
const chats = z.object({ data: z.array(z.object({ id: z.string(), is_group: z.boolean().nullish() })) });
const errorResponse = z.object({ error: z.object({ code: z.string().optional() }) });

export class MessagesDevError extends Error {
  readonly status?: number;
  readonly code?: string;
  /** It may have been carried out: never retried. */
  readonly ambiguous: boolean;
  readonly retryAfterMs?: number;

  constructor(message: string, { status, code, ambiguous = false, retryAfterMs }: {
    status?: number;
    code?: string;
    ambiguous?: boolean;
    retryAfterMs?: number;
  } = {}) {
    super(message);
    this.name = "MessagesDevError";
    this.status = status;
    this.code = code;
    this.ambiguous = ambiguous;
    this.retryAfterMs = retryAfterMs;
  }
}

/** On the global timers, so a test's or the replay's clock runs them. */
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryDelay(header: string | null): number | undefined {
  if (header && /^\d+$/.test(header)) return Number(header) * 1_000;
  const until = header ? Date.parse(header) : NaN;
  return Number.isFinite(until) ? Math.max(0, until - Date.now()) : undefined;
}

export class MessagesDevClient {
  readonly #key: string;
  /** focal's line, as `from` on every request: its phone number or Apple ID. */
  readonly line: string;
  private readonly storage: IMessageStorage;
  private readonly fetch: typeof fetch;
  private nextSendAt = 0;

  constructor(storage: IMessageStorage, line: string, request: typeof fetch = fetch) {
    const key = process.env.MESSAGES_DEV_API_KEY?.trim();
    if (!key) throw new MessagesDevError("MESSAGES_DEV_API_KEY is required");
    this.#key = key;
    this.line = line;
    this.storage = storage;
    this.fetch = request;
  }

  /** Sends text to a chat (cht_…) or a handle. Resolves to the obx_ outbox item. */
  async sendMessage(to: string, text: string, replyTo?: string): Promise<string> {
    await this.space();
    const result = await this.request("POST", "/messages",
      { from: this.line, to, text, ...replyTo !== undefined && { reply_to: replyTo } }, pending);
    return result.id;
  }

  async sendReaction(to: string, messageId: string, type: Tapback): Promise<string> {
    await this.space();
    const result = await this.request("POST", "/reactions", { from: this.line, to, message_id: messageId, type }, pending);
    return result.id;
  }

  /** Best effort, and skipped once the hour's requests run low. */
  async typing(to: string): Promise<void> {
    await this.request("POST", "/typing", { from: this.line, to, state: "on" }, z.unknown(), typingReserve);
  }

  async outboxStatus(id: string): Promise<z.output<typeof outboxItem>["status"]> {
    return (await this.request("GET", `/outbox?id=${encodeURIComponent(outboxId.parse(id))}`, undefined, outboxItem)).status;
  }

  /** Whether a chat on the line is a group, from its newest 100 chats; undefined when it isn't among them. */
  async isGroup(chatId: string): Promise<boolean | undefined> {
    const { data } = await this.request("GET", `/chats?from=${encodeURIComponent(this.line)}&limit=100`, undefined, chats);
    const chat = data.find((item) => item.id === chatId);
    return chat && chat.is_group === true;
  }

  /** Holds a message until a second after the line's last one. */
  private async space(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.nextSendAt);
    this.nextSendAt = at + lineSpacingMs;
    if (at > now) await wait(at - now);
  }

  private async request<Output>(
    method: string, path: string, body: object | undefined, schema: z.ZodType<Output>, reserve = 0,
  ): Promise<Output> {
    const headers = { Authorization: `Bearer ${this.#key}`, ...(body && { "Content-Type": "application/json" }) };
    const payload = body && JSON.stringify(body);
    for (let attempt = 0; ; attempt++) {
      const now = Date.now();
      const limited = this.storage.reserveRequest(now, reserve);
      if (limited) throw new MessagesDevError("messages.dev request budget reached", { retryAfterMs: limited.retryAt - now });

      let response: Response;
      try {
        response = await this.fetch(baseUrl + path, {
          method, headers, body: payload, redirect: "error", signal: AbortSignal.timeout(requestTimeoutMs),
        });
      } catch {
        throw new MessagesDevError("messages.dev request failed before a response was received", { ambiguous: true });
      }

      if (response.ok) {
        try {
          return schema.parse(await response.json());
        } catch {
          throw new MessagesDevError("messages.dev returned an unreadable success response", {
            status: response.status, ambiguous: true,
          });
        }
      }

      const code = errorResponse.safeParse(await response.json().catch(() => undefined)).data?.error.code;
      const { status } = response;
      const ambiguous = status === 408 || status >= 500;
      if (status === 429) {
        const retryAfterMs = retryDelay(response.headers.get("Retry-After")) ?? 1_000 * 2 ** attempt;
        if (attempt < maxRateRetries && retryAfterMs <= maxRetryAfterMs) {
          await wait(retryAfterMs);
          continue;
        }
        throw new MessagesDevError("messages.dev rate limited the request", { status, code, retryAfterMs });
      }
      throw new MessagesDevError("messages.dev rejected the request", { status, code, ambiguous });
    }
  }
}
