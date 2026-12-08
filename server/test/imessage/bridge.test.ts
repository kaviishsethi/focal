import { DatabaseSync } from "node:sqlite";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ChatSendError } from "../../src/bot/transport.ts";
import type { InboundEvent } from "../../src/bot/transport.ts";
import { createHttpServer } from "../../src/http/server.ts";
import { createPhotonBridge } from "../../src/imessage/bridge.ts";
import type { BridgeCommand } from "../../src/imessage/bridge.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";

const SECRET = "test-bridge-secret-value";

describe("createPhotonBridge", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  async function startServer() {
    const db = new DatabaseSync(":memory:");
    const storage = new IMessageStorage(db);
    const bridge = createPhotonBridge({
      secret: SECRET,
      logger: { info() {}, warn() {} },
      pollHoldMs: 250,
      commandTimeoutMs: 2_000,
      connectedTtlMs: 5_000,
    });
    const service = createHttpServer({ storage, photonBridge: bridge, logger: { warn() {} } });
    await new Promise<void>((resolve) => service.server.listen(0, "127.0.0.1", resolve));
    const port = (service.server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    cleanups.push(async () => {
      await bridge.stop();
      await service.close();
      db.close();
    });
    return { bridge, base };
  }

  it("rejects unauthorized requests with 401", async () => {
    const { base } = await startServer();
    expect((await fetch(`${base}/api/photon-bridge/poll`)).status).toBe(401);
    expect((await fetch(`${base}/api/photon-bridge/poll`, {
      headers: { authorization: "Bearer wrong" },
    })).status).toBe(401);
  });

  it("delivers inbound events in FIFO order per chat and returns 202", async () => {
    const { bridge, base } = await startServer();
    const seen: string[] = [];
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let secondDone!: () => void;
    const allDone = new Promise<void>((resolve) => {
      secondDone = resolve;
    });

    bridge.attach(async (event) => {
      if (event.kind === "message" && event.eventId === "e1") {
        seen.push("start:e1");
        await firstBlocked;
        seen.push("end:e1");
      } else {
        seen.push(`run:${event.eventId}`);
        secondDone();
      }
    });

    const makeEvent = (id: string): InboundEvent => ({
      kind: "message",
      eventId: id,
      groupId: "dm:imessage:+14155550101",
      messageId: `m-${id}`,
      handle: "+14155550101",
      fallbackName: "…0101",
      text: "hello",
      media: [],
      original: true,
      at: 1_700_000_000_000,
      directed: true,
      directedText: "hello",
      chatKind: "dm",
    });

    const r1 = await fetch(`${base}/api/photon-bridge/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
      body: JSON.stringify({ event: makeEvent("e1") }),
    });
    const r2 = await fetch(`${base}/api/photon-bridge/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
      body: JSON.stringify({ event: makeEvent("e2") }),
    });
    expect(r1.status).toBe(202);
    expect(r2.status).toBe(202);

    releaseFirst();
    await allDone;
    expect(seen).toEqual(["start:e1", "end:e1", "run:e2"]);
  });

  it("relays send (with PNG), direct, verifyGroup, and ChatSendError over poll/reply", async () => {
    const { bridge, base } = await startServer();
    const auth = { authorization: `Bearer ${SECRET}` };

    // Disconnected bridge fails fast without ambiguity.
    expect(bridge.connected()).toBe(false);
    await expect(bridge.transport.send("chat1", "hi", {}, new AbortController().signal))
      .rejects.toMatchObject({ name: "ChatSendError", ambiguous: false });

    // Start long-poll to mark bridge connected and receive commands immediately.
    const poll1 = fetch(`${base}/api/photon-bridge/poll`, { headers: auth });
    // Yield briefly so poll registers as waiter.
    await new Promise((r) => setTimeout(r, 20));
    expect(bridge.connected()).toBe(true);

    const png = Uint8Array.from([137, 80, 78, 71]);
    const sendPromise = bridge.transport.send("chat1", "nvda up", { imagePng: png }, new AbortController().signal);

    const pollRes1 = await poll1;
    expect(pollRes1.status).toBe(200);
    const { commands } = await pollRes1.json() as { commands: BridgeCommand[] };
    expect(commands).toHaveLength(1);
    const sendCmd = commands[0]!;
    expect(sendCmd.kind).toBe("send");
    if (sendCmd.kind === "send") {
      expect(sendCmd.options.imagePngBase64).toBe(Buffer.from(png).toString("base64"));
    }

    await fetch(`${base}/api/photon-bridge/reply`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ id: sendCmd.id, ok: true, messageId: "guid-123" }),
    });
    expect(await sendPromise).toBe("guid-123");

    // verifyGroup + direct error propagation
    const verifyPromise = bridge.verifyGroup("chat1");
    const directPromise = bridge.transport.direct!("+14155550199", "setup link").catch((err: unknown) => err);
    const pollRes2 = await fetch(`${base}/api/photon-bridge/poll`, { headers: auth });
    const batch2 = (await pollRes2.json() as { commands: BridgeCommand[] }).commands;
    expect(batch2.map((c) => c.kind)).toEqual(["verifyGroup", "direct"]);

    await fetch(`${base}/api/photon-bridge/reply`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ id: batch2[0]!.id, ok: true, verified: true }),
    });
    await fetch(`${base}/api/photon-bridge/reply`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ id: batch2[1]!.id, ok: false, ambiguous: false, contactFirst: true }),
    });

    expect(await verifyPromise).toBe(true);
    const directErr = await directPromise;
    expect(directErr).toBeInstanceOf(ChatSendError);
    expect(directErr).toMatchObject({ ambiguous: false, contactFirst: true });
  });
});
