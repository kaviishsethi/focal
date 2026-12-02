// `npm run imessage:replay -w server <fixture-dir>`: the demo rehearsal without a messages.dev account.
// Feeds recorded messages.dev webhooks through the inbox and the whole chat loop on a virtual clock, with
// messages.dev's API, the belief reader and Privy mocked, and prints the thread with what Bluff would send.
// Each of Bluff's sends comes back as a message.sent delivery, the way messages.dev reports it.
//
// The directory holds the webhook deliveries as *.json, delivered in file-name order at each one's
// timestamp, and scenario.json:
//   line     Bluff's number
//   members  [{ handle, name?, wallet }]: wallet true gives the member a wallet with Bluff's signer on
//   beliefs  [{ messageId, subject, assetClass, direction, horizon, confidence, tell? }]: what the
//            reader would find in that message
//   splits   [{ messageId, intent }]: what the split reader's model would return for that message as the
//            newest (the engine still checks it); any other message reads as no split
// Prices are the recorded test prices, and calls and share payments go to the paper executor, or to
// the executor a test passes (made on the replay's database). Each member's wallet address is made
// from their handle.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Belief } from "../basket/index.ts";
import { recordedCatalog } from "../bot/catalog.ts";
import { PaperExecutor } from "../bot/executor.ts";
import type { Executor } from "../bot/executor.ts";
import { createChatLoop } from "../bot/loop.ts";
import { ChatMembers } from "../bot/members.ts";
import { createSplitHandler } from "../bot/split-chat.ts";
import { BotStorage } from "../bot/storage.ts";
import { handleFallback } from "../bot/transport.ts";
import type { ChatWindow } from "../reader/types.ts";
import { modelIntent, SplitStorage, toIntent } from "../split/index.ts";
import { base58 } from "../split/pay.ts";
import { ChatIdentities } from "../wallets/identities.ts";
import { WalletStorage } from "../wallets/storage.ts";
import { MessagesDevClient } from "./client.ts";
import type { Tapback } from "./client.ts";
import { envelope, parseEvent } from "./events.ts";
import type { ParsedEvent } from "./events.ts";
import { IMessageInbox } from "./inbox.ts";
import { IMessageStorage } from "./storage.ts";
import { createIMessageTransport, tapbacks } from "./transport.ts";

const scenario = z.object({
  line: z.string(),
  members: z.array(z.object({ handle: z.string(), name: z.string().optional(), wallet: z.boolean() })),
  beliefs: z.array(z.object({
    messageId: z.string(),
    subject: z.string(),
    assetClass: z.enum(["crypto", "equity", "commodity", "fx", "other"]),
    direction: z.enum(["up", "down"]),
    horizon: z.enum(["today", "week", "weeks", "months", "unspecified"]),
    confidence: z.enum(["high", "medium", "low"]),
    tell: z.string().nullable().default(null),
  })),
  splits: z.array(z.object({ messageId: z.string(), intent: modelIntent })).default([]),
});

/** A replay member's wallet address: a valid Solana public key made from their handle. */
export const replayAddress = (handle: string) => base58(createHash("sha256").update(`replay:${handle}`).digest());

/** Moves time forward to `at`, running every timer due on the way. */
export type AdvanceTo = (at: number) => Promise<void>;

/** Bluff's sends get these IDs and GUIDs, in order, so a fixture can react to the card and reply to it. */
export const replayMessageId = (n: number) => `msg_bluff${String(n).padStart(4, "0")}`;
export const replayGuid = (n: number) => `B1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tailMs = 10 * 60_000;

export async function replay(
  dir: string, advanceTo: AdvanceTo, print: (line: string) => void,
  executor: (db: DatabaseSync) => Executor = (db) => new PaperExecutor(db),
): Promise<void> {
  const setup = scenario.parse(JSON.parse(readFileSync(join(dir, "scenario.json"), "utf8")));
  const deliveries = readdirSync(dir).filter((file) => file.endsWith(".json") && file !== "scenario.json").sort()
    .map((file) => envelope.parse(JSON.parse(readFileSync(join(dir, file), "utf8"))));
  const first = deliveries[0]?.timestamp;
  if (first === undefined) throw new Error("No webhook fixtures");
  const chats = new Set(deliveries.map(({ data }) => String(data.chat_id)));
  await advanceTo(first);

  const db = new DatabaseSync(":memory:");
  const wallets = new WalletStorage(db);
  const imessage = new IMessageStorage(db);
  const storage = new BotStorage(db);
  const members = new ChatMembers(db, wallets);
  for (const member of setup.members) {
    if (!member.wallet) continue;
    wallets.saveMember({ handle: member.handle, privyUserId: `replay-${member.handle}`, walletId: `replay-${member.handle}`, address: replayAddress(member.handle) }, first);
    wallets.setSigner(member.handle, "active", first);
    if (member.name) wallets.setDisplayName(member.handle, member.name, first);
  }

  const texts = new Map<string, string>();
  const clock = () => {
    const seconds = Math.round((Date.now() - first) / 1_000);
    return `+${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  };
  const re = (id: string | undefined) => {
    const text = id && texts.get(id);
    return text ? ` ↳ "${text.length > 24 ? `${text.slice(0, 24)}…` : text}"` : "";
  };
  const who = (handle: string) => members.name(handle, handleFallback(handle));

  let sent = 0;
  let outbox = 0;
  const pending = () => Response.json({ id: `obx_replay${++outbox}`, status: "pending" }, { status: 201 });
  const fetchMock: typeof fetch = async (input, init) => {
    const path = String(input).replace("https://api.messages.dev/v1", "");
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (path.startsWith("/chats?")) return Response.json({ data: [...chats].map((id) => ({ id, is_group: true })) });
    if (path === "/typing") return pending();
    if (path === "/reactions") {
      print(`${clock()}  bluff reacts ${tapbacks[body.type as Tapback]}${re(body.message_id)}`);
      return pending();
    }
    const n = ++sent;
    const lines = String(body.text).split("\n");
    texts.set(replayMessageId(n), lines[0]!);
    texts.set(replayGuid(n), lines[0]!);
    print(`${clock()}  bluff${re(body.reply_to)}: ${lines[0]}`);
    for (const line of lines.slice(1)) print(`${" ".repeat(13)}${line}`);
    const response = pending();
    const outboxId = `obx_replay${outbox}`;
    // messages.dev reports the message the outbox item became on the message.sent webhook.
    setTimeout(() => deliver({ eventId: replayMessageId(n), message: {
      messageId: replayMessageId(n), guid: replayGuid(n), chatId: body.to, fromMe: true, outboxId, sentAt: Date.now(),
    } }), 0);
    return response;
  };

  const readBeliefs = async (window: ChatWindow): Promise<Belief[]> => setup.beliefs.flatMap((found) => {
    const source = window.messages.find((message) => message.messageId === found.messageId);
    return source ? [{
      kind: "price" as const, id: `replay-${found.messageId}`, groupId: window.groupId, memberId: source.memberId,
      messageIds: [source.messageId], quote: source.text, subject: found.subject, ticker: null,
      assetClass: found.assetClass, direction: found.direction, horizon: found.horizon, confidence: found.confidence,
      tell: found.tell, at: source.at,
    }] : [];
  });

  const previousKey = process.env.MESSAGES_DEV_API_KEY;
  process.env.MESSAGES_DEV_API_KEY = "replay";
  const messagesDev = createIMessageTransport(new MessagesDevClient(imessage, setup.line, fetchMock), imessage);
  if (previousKey === undefined) delete process.env.MESSAGES_DEV_API_KEY;
  else process.env.MESSAGES_DEV_API_KEY = previousKey;
  const quiet = { info: () => {}, warn: (message: string) => print(`${clock()}  (log: ${message})`) };
  const splits = createSplitHandler({
    splits: new SplitStorage(db), messages: storage, logger: quiet, reads: {
      intent: async (window, split, names) => {
        const found = setup.splits.find((read) => read.messageId === window.messages.at(-1)?.messageId);
        return { ...found ? toIntent({ intent: found.intent }, window, split, names) : { intent: { kind: "none" } }, usage: null };
      },
      receipt: async () => ({ rejection: "unreadable", usage: null }),
    },
  });
  const loop = createChatLoop({
    transport: messagesDev.transport, storage, members, identities: new ChatIdentities(db), wallets,
    executor: executor(db), splits, catalog: recordedCatalog(), readBeliefs, readMarkets: async () => [],
    setupUrl: "https://bluff.example/setup", logger: quiet, random: () => 0.5,
  });
  const inbox = new IMessageInbox(imessage, async (event, eventId) => {
    const inbound = await messagesDev.inbound(event, eventId);
    if (inbound) await loop.receive(inbound);
  }, quiet);
  // The same steps the webhook takes after verifying the signature.
  const deliver = (parsed: ParsedEvent) => {
    if (!imessage.acceptEvent(parsed, Date.now())) return;
    messagesDev.delivered();
    inbox.kick();
  };
  inbox.start();

  try {
    for (const received of deliveries) {
      await advanceTo(received.timestamp);
      const parsed = parseEvent(received);
      const event = parsed?.event;
      if (event?.type === "message.received") {
        texts.set(event.messageId, event.text);
        texts.set(event.guid, event.text);
        print(`${clock()}  ${who(event.senderHandle)}${re(event.replyToGuid)}: ${event.text}`);
      } else if (event?.type === "reaction.added" || event?.type === "reaction.removed") {
        const emoji = tapbacks[event.reactionType as Tapback] ?? event.reactionType;
        print(`${clock()}  ${who(event.senderHandle)} ${event.added ? "reacts" : "removes"} ${emoji}${re(event.messageId)}`);
      }
      if (parsed) deliver(parsed);
    }
    await advanceTo(Date.now() + tailMs);
  } finally {
    await inbox.stop();
    await loop.stop();
    db.close();
  }
}

/** A virtual clock for the CLI: Date.now and the timer functions run on it, so minutes take milliseconds. */
function virtualClock(start: number): AdvanceTo {
  interface Timer { at: number; seq: number; run: () => void; every?: number }
  let now = start;
  let seq = 0;
  const timers = new Map<number, Timer>();
  const handle = (id: number) => ({
    id, ref() { return this; }, unref() { return this; }, hasRef: () => false, refresh() { return this; },
    [Symbol.toPrimitive]: () => id,
  });
  const schedule = (run: () => void, ms: number | undefined, every?: number) => {
    const id = ++seq;
    timers.set(id, { at: now + Math.max(0, ms ?? 0), seq: id, run, every });
    return handle(id);
  };
  const clear = (timer: unknown) => {
    if (timer && typeof timer === "object" && "id" in timer) timers.delete(Number(timer.id));
  };
  Date.now = () => now;
  Object.assign(globalThis, {
    setTimeout: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => schedule(() => fn(...args), ms),
    setInterval: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
      schedule(() => fn(...args), ms, Math.max(1, ms ?? 1)),
    clearTimeout: clear,
    clearInterval: clear,
  });
  const settle = async () => {
    for (let round = 0; round < 50; round++) await new Promise((done) => setImmediate(done));
  };
  return async (at) => {
    for (;;) {
      await settle();
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= at)
        .sort(([, a], [, b]) => a.at - b.at || a.seq - b.seq)[0];
      if (!due) break;
      const [id, timer] = due;
      now = Math.max(now, timer.at);
      if (timer.every) timer.at += timer.every;
      else timers.delete(id);
      timer.run();
    }
    now = Math.max(now, at);
    await settle();
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: npm run imessage:replay -w server <fixture-dir>");
    process.exitCode = 1;
  } else {
    try {
      await replay(dir, virtualClock(0), (line) => console.log(line));
    } catch (error) {
      console.error(error instanceof Error ? error.message : "replay failed");
      process.exitCode = 1;
    }
  }
}
