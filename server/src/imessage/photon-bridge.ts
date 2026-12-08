// Mac-side Photon iMessage relay (`npm run photon:bridge -w server`): reads local Messages.app
// chat.db via Photon, forwards inbound events over HTTPS to the hosted focal server (Railway),
// and executes outbound sends/verifications locally via AppleScript. Requires no open ports.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { ChatSendError } from "../bot/transport.ts";
import type { InboundEvent, SendOptions } from "../bot/transport.ts";
import { LockHeld, lockDatabase } from "../lock.ts";
import type { BridgeCommand, BridgeReply } from "./bridge.ts";
import { createPhotonIMessage } from "./photon.ts";
import { IMessageStorage } from "./storage.ts";

const dataDir = process.env.FOCAL_DATA_DIR?.trim() || fileURLToPath(new URL("../../../data", import.meta.url));
const bridgeUrl = process.env.PHOTON_BRIDGE_URL?.trim().replace(/\/+$/, "");
const bridgeSecret = process.env.PHOTON_BRIDGE_SECRET?.trim();

if (!bridgeUrl || !bridgeSecret) {
  console.error("Set PHOTON_BRIDGE_URL and PHOTON_BRIDGE_SECRET to run the Mac Photon bridge.");
  process.exit(1);
}

const headers = {
  authorization: `Bearer ${bridgeSecret}`,
  "content-type": "application/json",
};

async function postJson(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(`${bridgeUrl}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(15_000),
  });
}

async function forwardEvent(event: InboundEvent): Promise<void> {
  console.info("Forwarding inbound event to Railway", {
    kind: event.kind,
    chatKind: "chatKind" in event ? event.chatKind : undefined,
  });
  const response = await postJson("/api/photon-bridge/events", { event });
  if (!response.ok) {
    throw new Error(`Bridge event upload failed with HTTP ${response.status}`);
  }
}

async function sendReply(reply: BridgeReply): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await postJson("/api/photon-bridge/reply", reply);
      if (response.ok) return;
      if (response.status >= 400 && response.status < 500) return;
    } catch {
      // Retry transient network errors.
    }
    await wait(300 * (attempt + 1));
  }
}

async function run(): Promise<void> {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const release = lockDatabase(join(dataDir, "photon-bridge.lock"));
  const db = new DatabaseSync(join(dataDir, "photon-bridge.sqlite"));
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");

  const storage = new IMessageStorage(db);
  // Seed the checkpoint on first boot so Photon's 1.5s catch-up heartbeat is active from the first
  // message (catching macOS Messages.app WAL flush races) without replaying historical threads.
  if (!storage.getState("photon:checkpoint")) {
    storage.setState("photon:checkpoint", String(Date.now()));
  }
  const photon = createPhotonIMessage({
    storage,
    databasePath: process.env.PHOTON_CHAT_DB_PATH?.trim() || undefined,
    logger: console,
  });

  const controller = new AbortController();
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    controller.abort();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  async function executeCommand(cmd: BridgeCommand): Promise<void> {
    console.info("Executing Railway command", { kind: cmd.kind });
    try {
      if (cmd.kind === "send") {
        const { imagePngBase64, ...rest } = cmd.options;
        const sendOptions: SendOptions = {
          ...rest,
          ...(imagePngBase64 ? { imagePng: Buffer.from(imagePngBase64, "base64") } : {}),
        };
        const messageId = await photon.transport.send(cmd.groupId, cmd.text, sendOptions, controller.signal);
        console.info("Sent iMessage via AppleScript", { kind: cmd.kind });
        await sendReply({ id: cmd.id, ok: true, messageId });
        return;
      }
      if (cmd.kind === "direct") {
        await photon.transport.direct?.(cmd.handle, cmd.text);
        console.info("Sent direct iMessage via AppleScript", { kind: cmd.kind });
        await sendReply({ id: cmd.id, ok: true });
        return;
      }
      if (cmd.kind === "verifyGroup") {
        const verified = await photon.verifyGroup(cmd.groupId);
        await sendReply({ id: cmd.id, ok: true, verified });
      }
    } catch (error) {
      console.warn("Railway command failed", {
        kind: cmd.kind,
        error: error instanceof Error ? error.message : "unknown error",
      });
      if (error instanceof ChatSendError) {
        await sendReply({ id: cmd.id, ok: false, ambiguous: error.ambiguous, contactFirst: error.contactFirst });
      } else {
        await sendReply({ id: cmd.id, ok: false, ambiguous: true });
      }
    }
  }

  async function pollLoop(): Promise<void> {
    let failures = 0;
    let connectedLogged = false;
    while (!stopping) {
      try {
        const response = await fetch(`${bridgeUrl}/api/photon-bridge/poll`, {
          headers: { authorization: `Bearer ${bridgeSecret}` },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        if (!connectedLogged) {
          console.info(`Photon Mac bridge connected to ${bridgeUrl}`);
          connectedLogged = true;
        }
        failures = 0;
        const data = await response.json() as { commands?: BridgeCommand[] };
        for (const cmd of data.commands ?? []) {
          void executeCommand(cmd);
        }
      } catch (error) {
        if (stopping) break;
        connectedLogged = false;
        failures += 1;
        const delayMs = Math.min(15_000, 1_000 * 2 ** Math.min(failures - 1, 4));
        const msg = error instanceof Error ? error.message : "unknown error";
        console.warn(`Photon bridge poll failed (${msg}); retrying in ${delayMs}ms`);
        await wait(delayMs, undefined, { signal: controller.signal }).catch(() => {});
      }
    }
  }

  try {
    await photon.start(forwardEvent);
    console.info("Photon local iMessage watcher is on (bridge mode)");
    await pollLoop();
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await photon.stop().catch(() => {});
    db.close();
    release();
  }
}

try {
  await run();
} catch (error) {
  const message = error instanceof LockHeld ? error.message : (error instanceof Error ? error.message : "Photon bridge stopped");
  console.error(message);
  process.exitCode = 1;
}
