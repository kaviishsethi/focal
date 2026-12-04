// An HTTP server on a free port with whatever routes a test gives it, and a client that keeps the demo cookie.
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { PaperExecutor } from "../../src/bot/executor.ts";
import { ChatMembers } from "../../src/bot/members.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { DemoCatalog, demoReader } from "../../src/http/demo-sandbox.ts";
import { createHttpServer } from "../../src/http/server.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";
import { createReceiptService } from "../../src/receipts/index.ts";
import { SocialStorage } from "../../src/social/index.ts";
import { TakeIntakeService } from "../../src/sources/intake.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";

type Routes = Omit<Parameters<typeof createHttpServer>[0], "storage">;

export interface Reply {
  status: number;
  headers: Headers;
  text: string;
  body: any;
  bytes: Uint8Array;
}

export async function serve(routes: Routes) {
  const service = createHttpServer({ storage: new IMessageStorage(new DatabaseSync(":memory:")), logger: { warn: () => {} }, ...routes });
  await new Promise<void>((resolve) => service.server.listen(0, "127.0.0.1", resolve));
  const { port } = service.server.address() as AddressInfo;

  /** A visitor: their demo cookie is kept across requests, as a browser keeps it. */
  function visitor() {
    let cookie: string | undefined;
    return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
          ...body === undefined ? {} : { "content-type": "application/json" },
          ...cookie ? { cookie } : {},
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = response.headers.get("set-cookie");
      if (set) cookie = set.split(";", 1)[0];
      const bytes = new Uint8Array(await response.arrayBuffer());
      const text = new TextDecoder().decode(bytes);
      return { status: response.status, headers: response.headers, text, bytes, body: text.startsWith("{") ? JSON.parse(text) : null };
    };
  }

  return { visitor, close: () => service.close() };
}

/** A PNG's width and height, from its IHDR chunk. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!signature.every((byte, index) => bytes[index] === byte)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Bluff's own stores on one in-memory database, priced by the demo's venues and paper-executed, as main.ts wires them. */
export function stack(now = Date.now()) {
  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const storage = new BotStorage(db);
  const identities = new ChatIdentities(db);
  const members = new ChatMembers(db, wallets, identities);
  const catalog = new DemoCatalog(now);
  const execution = new ExecutionStorage(db);
  const social = new SocialStorage(db);
  const receipts = createReceiptService({ db, env: {}, logger: { warn: () => {} } });
  const executor = new PaperExecutor(db, { perps: (at) => catalog.forTime(at).perps });
  const source = { db, members, catalog, execution, social, receipts, identities };
  return { db, wallets, storage, identities, members, catalog, execution, social, receipts, executor, source };
}

export type Stack = ReturnType<typeof stack>;

/** Posts a card in `groupId` on `text`, said by `author`, the way the chat loop does; resolves to its offer ID. */
export async function postCard(world: Stack, groupId: string, author: { handle: string; name: string }, text: string, at = Date.now()) {
  const intake = new TakeIntakeService({
    catalog: world.catalog, readBeliefs: (window) => demoReader.readBeliefs(window), readMarkets: demoReader.readMarkets, history: () => [],
    now: () => at,
  });
  const { offer } = await intake.evaluate(text, { source: "web", externalId: `m-${at}`, groupId, authorHandle: author.handle, authorName: author.name, at });
  if (!offer) throw new Error(`no card on "${text}"`);
  world.storage.recordRead(groupId, "imessage", at);
  world.members.see(groupId, author.handle, author.name, at);
  for (const belief of offer.beliefs) world.storage.addBelief(belief, at);
  const offerId = `offer-${at}`;
  world.storage.reserveOffer(offerId, offer.basket);
  world.storage.recordCard(offerId, `card-${at}`, at);
  return offerId;
}
