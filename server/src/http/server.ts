import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { setImmediate } from "node:timers/promises";
import { envelope, parseEvent } from "../imessage/events.ts";
import type { ChatEvent } from "../imessage/events.ts";
import { verifySignature, webhookKey } from "../imessage/signature.ts";
import type { IMessageStorage } from "../imessage/storage.ts";
import { httpConfig } from "./config.ts";

async function readBody(request: IncomingMessage): Promise<Buffer | undefined> {
  if (Number(request.headers["content-length"]) > httpConfig.maxBodyBytes) return;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > httpConfig.maxBodyBytes) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

interface HttpOptions {
  storage: IMessageStorage;
  onEvent: (event: ChatEvent) => void | Promise<void>;
  logger?: Pick<Console, "warn">;
}

export function createHttpServer({ storage, onEvent, logger = console }: HttpOptions) {
  const key = webhookKey();
  const processing = new Set<Promise<void>>();
  const server = createServer({
    requestTimeout: httpConfig.requestTimeoutMs,
    connectionsCheckingInterval: 1_000,
  }, (request, response) => {
    void route(request, response).catch(() => {
      logger.warn("Webhook request failed");
      if (!response.headersSent && !response.destroyed) response.writeHead(503).end();
    });
  });
  server.headersTimeout = httpConfig.requestTimeoutMs;

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // The subscription URL includes a version query parameter.
    const path = request.url?.split("?", 1)[0];
    if (request.method === "GET" && path === "/healthz") {
      response.writeHead(200).end();
      return;
    }
    if (request.method !== "POST" || path !== "/webhooks/linq") {
      response.writeHead(404).end();
      return;
    }
    const body = await readBody(request);
    if (!body) {
      response.writeHead(413, { Connection: "close" }).end();
      request.resume();
      return;
    }
    if (!verifySignature(key, body, request.headers)) {
      response.writeHead(401).end();
      return;
    }

    let received: ReturnType<typeof envelope.parse>;
    let parsed: ReturnType<typeof parseEvent>;
    try {
      received = envelope.parse(JSON.parse(body.toString("utf8")));
      parsed = parseEvent(received);
    } catch {
      response.writeHead(400).end();
      return;
    }

    const { event_id: eventId } = received;
    const event = parsed?.event;
    const accepted = storage.acceptEvent(eventId, parsed?.memberHandle, parsed?.receivingLine,
      event?.type === "message.received" ? event.sentAt : undefined);
    response.writeHead(200).end();
    if (!accepted) return;
    if (!event) {
      logger.warn("Ignored Linq webhook", { eventId });
      return;
    }

    const task = setImmediate().then(() => onEvent(event)).catch(() => {
      logger.warn("Linq webhook processing failed", { eventId });
    }).finally(() => processing.delete(task));
    processing.add(task);
  }

  let shutdown: Promise<void> | undefined;
  return {
    server,
    close(): Promise<void> {
      shutdown ??= new Promise<void>((resolve, reject) => server.close((error) => {
        if (error) reject(error);
        else resolve();
      })).then(async () => {
        await Promise.all(processing);
      });
      return shutdown;
    },
  };
}
