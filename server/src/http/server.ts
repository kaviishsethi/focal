import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { photonBridgePrefix } from "../imessage/bridge.ts";
import type { PhotonBridge } from "../imessage/bridge.ts";
import { envelope, parseEvent } from "../imessage/events.ts";
import { verifySignature } from "../imessage/signature.ts";
import type { IMessageStorage } from "../imessage/storage.ts";
import type { SetupApi } from "../wallets/api.ts";
import { httpConfig } from "./config.ts";
import { dashboardApiPrefix } from "./dashboard-api.ts";
import type { DashboardApi } from "./dashboard-api.ts";
import { injectMeta } from "./og.ts";
import type { PageMetaResolver } from "./og.ts";
import { paymentsApiPrefixes } from "./payments-api.ts";
import type { PaymentsApi } from "./payments-api.ts";
import { publicApiPrefixes } from "./public-api.ts";
import type { PublicApi } from "./public-api.ts";
import { serveStatic } from "./static.ts";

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
  /** messages.dev's webhook signing secret (signature.ts webhookSecret); without it the webhook route is off. */
  webhookSecret?: string;
  /** Called after a new event is stored and acknowledged: the inbox processes it from storage. */
  onAccepted?: () => void;
  /** The /api/setup/ routes behind the setup and access pages. */
  setupApi?: SetupApi;
  /** The public pages' routes: /api/receipts/, /api/groups/, /api/rivalries/ and /api/takes. */
  publicApi?: PublicApi;
  /** /api/dashboard/: a signed-in member's portfolio. */
  dashboardApi?: DashboardApi;
  /** /api/tabs/ and /api/payments/: live authenticated group tabs and USDC settlement. */
  paymentsApi?: PaymentsApi;
  /** /api/photon-bridge/: authenticated relay for a remote Mac running Photon iMessage. */
  photonBridge?: PhotonBridge;
  /** Each page's title and link-preview tags, put into index.html; `publicUrl` makes their links absolute. */
  pageMeta?: PageMetaResolver;
  publicUrl?: string;
  /** The built web app to serve at /. */
  webRoot?: string;
  logger?: Pick<Console, "warn">;
}

export function createHttpServer({
  storage, webhookSecret: secret, onAccepted, setupApi, publicApi, dashboardApi, paymentsApi, photonBridge, pageMeta, publicUrl, webRoot, logger = console,
}: HttpOptions) {
  const server = createServer({
    requestTimeout: httpConfig.requestTimeoutMs,
    connectionsCheckingInterval: 1_000,
  }, (request, response) => {
    void route(request, response).catch(() => {
      logger.warn("HTTP request failed");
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
    if (path?.startsWith("/api/setup/") && setupApi) {
      await setupApi(request, response, path);
      return;
    }
    if (publicApi && path && publicApiPrefixes.some((prefix) => path.startsWith(prefix))) {
      await publicApi(request, response, path);
      return;
    }
    if (dashboardApi && path?.startsWith(dashboardApiPrefix)) {
      await dashboardApi(request, response, path);
      return;
    }
    if (paymentsApi && path && paymentsApiPrefixes.some((prefix) => path.startsWith(prefix))) {
      await paymentsApi(request, response, path);
      return;
    }
    if (photonBridge && path?.startsWith(photonBridgePrefix)) {
      await photonBridge.handleHttp(request, response, path);
      return;
    }
    if (request.method === "POST" && path === "/messages-dev/webhook" && secret) {
      await webhook(request, response, secret);
      return;
    }
    const head = request.method === "HEAD";
    const page = pageMeta && (async (html: string, route: string) =>
      injectMeta(html, await pageMeta(route, new URL(request.url ?? "/", "http://localhost").searchParams), publicUrl));
    if ((request.method === "GET" || head) && path && webRoot && await serveStatic(webRoot, path, response, head, page)) return;
    response.writeHead(404).end();
  }

  async function webhook(request: IncomingMessage, response: ServerResponse, secret: string): Promise<void> {
    const body = await readBody(request);
    if (!body) {
      response.writeHead(413, { Connection: "close" }).end();
      request.resume();
      return;
    }
    if (!verifySignature(secret, body, request.headers)) {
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

    if (!parsed) {
      response.writeHead(200).end();
      logger.warn("Ignored iMessage webhook", { event: received.event });
      return;
    }
    // Stored before the 200, so a crash after it loses nothing: the inbox finishes it on restart.
    const accepted = storage.acceptEvent(parsed);
    response.writeHead(200).end();
    if (accepted) onAccepted?.();
  }

  let shutdown: Promise<void> | undefined;
  return {
    server,
    close(): Promise<void> {
      shutdown ??= new Promise<void>((resolve, reject) => server.close((error) => {
        if (error) reject(error);
        else resolve();
      }));
      return shutdown;
    },
  };
}
