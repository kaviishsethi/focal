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
  private queue = Promise.resolve();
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
    const request = this.queue.then(() => this.request(path)).catch(() => undefined);
    this.queue = request.then(() => undefined);
    return request;
  }

  private refuse(): undefined {
    this.blocked = true;
    this.warn(`${this.name} refused requests from this location`);
    return undefined;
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
    const response = await this.fetch(this.base + path, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      headers: this.headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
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
      const retryAfter = response.headers.get("retry-after");
      const retryAt = retryAfter === null ? 0 : /^\d+$/.test(retryAfter)
        ? this.now() + Number(retryAfter) * 1_000 : Date.parse(retryAfter);
      const backoff = Math.min(120_000, 5_000 * 2 ** Math.min(this.failures++, 5));
      this.cooldownUntil = Math.max(this.now() + backoff, retryAt || 0);
      return;
    }
    if (!response.ok) return;
    this.failures = 0;
    return body;
  }
}
