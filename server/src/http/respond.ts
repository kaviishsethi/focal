// What every public route shares: JSON and PNG answers, a small JSON body, a plain path ID, and the demo session a
// request carries.
import type { IncomingMessage, ServerResponse } from "node:http";

const maxBodyBytes = 8 * 1024;
const idPattern = /^[A-Za-z0-9_.:-]{1,128}$/;

const securityHeaders = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function json(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    ...securityHeaders, "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(text),
  }).end(text);
}

/** A card PNG. `cache`: how long a share preview may keep it, for a card that never changes. */
export function png(response: ServerResponse, bytes: Uint8Array, head: boolean, cacheSeconds = 0): void {
  response.writeHead(200, {
    ...securityHeaders, ...cacheSeconds > 0 && { "cache-control": `public, max-age=${cacheSeconds}` },
    "content-type": "image/png", "content-length": bytes.byteLength,
  });
  response.end(head ? undefined : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

/** Lets any origin read the answer (no cookies ride along): for public read and preview routes only. */
export function allowCors(response: ServerResponse): void {
  response.setHeader("access-control-allow-origin", "*");
}

/** A refusal: `message` is what the page shows, else "not found" or "bad request". */
export const fail = (response: ServerResponse, status: number, message?: string) =>
  json(response, status, { error: message ?? (status === 404 ? "not found" : "bad request") });

/** The body as JSON, or undefined when it's over 8KB or not JSON. */
export async function readJson(request: IncomingMessage): Promise<unknown> {
  if (Number(request.headers["content-length"]) > maxBodyBytes) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBodyBytes) return undefined;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8") || "{}");
  } catch {
    return undefined;
  }
}

/** A path segment, decoded, or undefined when it isn't a plain ID. */
export function segment(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    const decoded = decodeURIComponent(raw);
    return idPattern.test(decoded) ? decoded : undefined;
  } catch {
    return undefined;
  }
}

const demoCookie = "bluff_demo_sid";

/** The caller's demo session ID: the x-bluff-demo-session header, else the ?session= parameter, else the cookie. */
export function sessionOf(request: IncomingMessage): string | undefined {
  const header = request.headers["x-bluff-demo-session"];
  if (typeof header === "string" && header) return header;
  const query = new URL(request.url ?? "/", "http://localhost").searchParams.get("session");
  if (query) return query;
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === demoCookie) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** Hands a new session's ID back, as the cookie and (for header clients) the header. */
export function keepSession(response: ServerResponse, sessionId: string): void {
  response.setHeader("set-cookie", `${demoCookie}=${sessionId}; Path=/; HttpOnly; SameSite=Lax`);
  response.setHeader("x-bluff-demo-session", sessionId);
}

/** The bearer token on a request, or undefined. */
export const bearerOf = (request: IncomingMessage) => /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1];

/** A dollar amount from a body: positive, whole cents, at most $10,000 (the chat's typo guard). Micro-USD, or undefined. */
export function amountMicros(value: unknown): bigint | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 10_000) return undefined;
  const cents = Math.round(value * 100);
  if (Math.abs(cents - value * 100) > 1e-6) return undefined;
  return BigInt(cents) * 10_000n;
}
