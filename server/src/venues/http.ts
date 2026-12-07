import { setTimeout as sleep } from "node:timers/promises";

export interface VenueOptions {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<unknown>;
  warn?: (line: string) => void;
}

const maxBodyBytes = 32 * 1_024 * 1_024;

async function readBody(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size).toString("utf8");
      size += value.byteLength;
      if (size > maxBodyBytes) {
        await reader.cancel();
        return "";
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

function isGeoBlock(value: unknown): boolean {
  if (typeof value === "string") {
    return /\b(?:geo[_ -]?(?:blocked|restricted)|geographic(?:al)?[_ -]restriction|(?:unavailable|restricted|blocked|not available|not supported)\s+(?:in|from)\s+(?:your|this)\s+(?:region|country|location|jurisdiction))\b/i.test(value);
  }
  if (value === null || typeof value !== "object") return false;
  return ["code", "error", "message", "detail"].some((key) => isGeoBlock(Reflect.get(value, key)));
}

/**
 * A trading call's result. "not_sent": refused before any request left (stopped, refused location,
 * or cooling down). "no_response": the request may have reached the venue. Otherwise the status and
 * parsed body, which the caller reads; nothing is logged.
 */
export type SendResult =
  | { kind: "not_sent" }
  | { kind: "no_response" }
  | { kind: "response"; status: number; body: unknown };

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function pathSegment(value: string): string | undefined {
  return value && value !== "." && value !== ".." ? encodeURIComponent(value) : undefined;
}

export class VenueHttp {
  readonly now: () => number;
  private readonly shutdown = new AbortController();
  private readonly fetch: typeof fetch;
  private readonly sleep: NonNullable<VenueOptions["sleep"]>;
  private readonly warn: NonNullable<VenueOptions["warn"]>;
  private readonly name: string;
  private readonly base: string;
  private readonly headers: HeadersInit;
  private readonly spacingMs: number;
  // Three lanes through one rate limit: trading calls first, live quote refreshes second, background crawls last.
  private readonly urgent: (() => Promise<void>)[] = [];
  private readonly priority: (() => Promise<void>)[] = [];
  private readonly normal: (() => Promise<void>)[] = [];
  private readonly warnedStatuses = new Set<string>();
  private draining = false;
  private nextRequestAt = 0;
  private cooldownUntil = 0;
  private failures = 0;
  private blocked = false;

  constructor(name: string, base: string, spacingMs: number, headers: HeadersInit, options: VenueOptions) {
    this.name = name;
    this.base = base;
    this.spacingMs = spacingMs;
    this.headers = headers;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms, signal) => sleep(ms, undefined, { signal }));
    this.warn = options.warn ?? console.warn;
  }

  get refused(): boolean { return this.blocked; }

  stop(): void { this.shutdown.abort(); }

  get(path: string): Promise<unknown> {
    return this.schedule(this.normal, () => this.request(path), undefined);
  }

  /** A user-facing read (live quote/orderbook refresh), queued ahead of background crawls and behind trades. */
  getPriority(path: string): Promise<unknown> {
    return this.schedule(this.priority, () => this.request(path), undefined);
  }

  /** A trading call (an order build or an execute), ahead of every queued read. Never retried. */
  send(method: "GET" | "POST", path: string, body?: unknown): Promise<SendResult> {
    return this.schedule(this.urgent, () => this.trade(method, path, body), { kind: "no_response" });
  }

  private schedule<T>(lane: (() => Promise<void>)[], work: () => Promise<T>, failed: T): Promise<T> {
    return new Promise((resolve) => {
      lane.push(() => work().then(resolve, () => resolve(failed)));
      queueMicrotask(() => void this.drain());
    });
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (
        let next = this.urgent.shift() ?? this.priority.shift() ?? this.normal.shift();
        next;
        next = this.urgent.shift() ?? this.priority.shift() ?? this.normal.shift()
      ) {
        await next();
      }
    } finally {
      this.draining = false;
    }
  }

  private async trade(method: "GET" | "POST", path: string, payload: unknown): Promise<SendResult> {
    const { signal } = this.shutdown;
    if (this.blocked || signal.aborted || this.now() < this.cooldownUntil) return { kind: "not_sent" };
    const wait = this.nextRequestAt - this.now();
    if (wait > 0) await this.sleep(wait, signal);
    if (signal.aborted) return { kind: "not_sent" };
    this.nextRequestAt = this.now() + this.spacingMs;
    let response: Response;
    try {
      response = await this.fetch(this.base + path, {
        method,
        redirect: "error",
        cache: "no-store",
        headers: { ...this.headers as Record<string, string>, ...payload === undefined ? {} : { "content-type": "application/json" } },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      });
    } catch {
      return { kind: "no_response" };
    }
    const raw = await readBody(response).catch(() => "");
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      body = undefined;
    }
    // A plain 403 here can be a missing API key, so only a location block latches the client.
    if (response.status === 451 || isGeoBlock(body) || (body === undefined && isGeoBlock(raw.slice(0, 4_096)))) this.refuse();
    // Rate-limited: the trade isn't retried, but every call after it waits out the shared cooldown.
    if (response.status === 429) this.backOff(response);
    return { kind: "response", status: response.status, body };
  }

  /** The shared cooldown after a 429 or 5xx: Retry-After when given, else doubling from 5 s to 2 min. */
  private backOff(response: Response): void {
    const retryAfter = response.headers.get("retry-after");
    const retryAt = retryAfter === null ? 0 : /^\d+$/.test(retryAfter)
      ? this.now() + Number(retryAfter) * 1_000 : Date.parse(retryAfter);
    const backoff = Math.min(120_000, 5_000 * 2 ** Math.min(this.failures++, 5));
    this.cooldownUntil = Math.max(this.now() + backoff, retryAt || 0);
  }

  private refuse(): undefined {
    this.blocked = true;
    this.warn(`${this.name} refused requests from this location`);
    return undefined;
  }

  private warnOnce(key: string, message: string): void {
    if (this.warnedStatuses.has(key)) return;
    this.warnedStatuses.add(key);
    this.warn(message);
  }

  private pathPrefix(path: string): string {
    const bare = path.split("?")[0] ?? path;
    return bare.split("/").slice(0, 3).join("/") || "/";
  }

  private async request(path: string): Promise<unknown> {
    const { signal } = this.shutdown;
    if (this.blocked || signal.aborted) return;
    // End the current crawl/quote on backoff. A later caller can try after the cooldown.
    if (this.now() < this.cooldownUntil) return;
    const wait = this.nextRequestAt - this.now();
    if (wait > 0) await this.sleep(wait, signal);
    if (signal.aborted) return;
    this.nextRequestAt = this.now() + this.spacingMs;
    const prefix = this.pathPrefix(path);
    let response: Response;
    try {
      response = await this.fetch(this.base + path, {
        method: "GET",
        redirect: "error",
        cache: "no-store",
        headers: this.headers,
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
    } catch {
      if (!signal.aborted) this.warnOnce(`err:${prefix}`, `${this.name} request failed (${prefix})`);
      return;
    }
    if (response.status === 403 || response.status === 451) {
      void response.body?.cancel().catch(() => undefined);
      return this.refuse();
    }
    // Recognize structured geo blocks and plain-text venue error messages without logging either.
    const raw = await readBody(response).catch(() => "");
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      if (isGeoBlock(raw.slice(0, 4_096))) return this.refuse();
    }
    if (isGeoBlock(body)) return this.refuse();
    if (response.status === 429 || response.status >= 500) {
      this.backOff(response);
      return;
    }
    if (!response.ok) {
      this.warnOnce(`${response.status}:${prefix}`, `${this.name} ${response.status} ${prefix}`);
      return;
    }
    this.failures = 0;
    this.warnedStatuses.delete(`err:${prefix}`);
    return body;
  }
}
