import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { Attachment, Chat, DispatchEvents, Message, SendRequest } from "@photon-ai/imessage-kit";
import type { InboundEvent } from "../../src/bot/transport.ts";
import {
  cleanMessageText, createPhotonIMessage, groupIdOf, normalizeGuid, parseParticipant, reactionEmoji, scopeOf,
} from "../../src/imessage/photon.ts";
import type { PhotonSdk } from "../../src/imessage/photon.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";

function fakeMessage(overrides: Partial<Message> = {}): Message {
  return {
    rowId: 1,
    id: "GUID-MSG-1",
    chatId: "iMessage;+;chat123456",
    chatKind: "group",
    participant: "+15551234567",
    service: "iMessage",
    text: "nvda going to pump",
    kind: "text",
    isFromMe: false,
    isRead: false,
    isSent: false,
    isDelivered: true,
    isDowngraded: false,
    didNotifyRecipient: true,
    isAutoReply: false,
    isSystem: false,
    isForwarded: false,
    isAudioMessage: false,
    isPlayed: false,
    isExpirable: false,
    hasError: false,
    errorCode: 0,
    isSpam: false,
    isContactKeyVerified: false,
    hasUnseenMention: false,
    wasDeliveredQuietly: false,
    isEmergencySos: false,
    isCriticalAlert: false,
    isOffGrid: false,
    createdAt: new Date(1_700_000_000_000),
    deliveredAt: null,
    readAt: null,
    playedAt: null,
    editedAt: null,
    retractedAt: null,
    recoveredAt: null,
    replyToMessageId: null,
    threadRootMessageId: null,
    affectedParticipant: null,
    newGroupName: null,
    sendEffect: null,
    appBundleId: null,
    isInvisibleInkRevealed: false,
    expireStatus: "active",
    shareActivity: "none",
    shareDirection: "none",
    scheduleKind: "none",
    scheduleStatus: "none",
    segmentCount: 1,
    hasAttachments: false,
    reaction: null,
    attachments: [],
    ...overrides,
  };
}

function makeHarness() {
  const db = new DatabaseSync(":memory:");
  const storage = new IMessageStorage(db);
  let watchers: DispatchEvents = {};
  const sent: SendRequest[] = [];
  const hydrated = new Map<string, Message>();
  const chats: Chat[] = [];

  const sdk: PhotonSdk = {
    send: vi.fn(async (req: SendRequest) => {
      sent.push(req);
    }),
    startWatching: vi.fn(async (events: DispatchEvents = {}) => {
      watchers = events;
    }),
    stopWatching: vi.fn(),
    listChats: vi.fn(async () => chats),
    getMessages: vi.fn(async () => [...hydrated.values()]),
    close: vi.fn(async () => {}),
  };

  const photon = createPhotonIMessage({
    sdk,
    storage,
    lineSpacingMs: 0,
    sendAckTimeoutMs: 50,
    attachmentRetryMs: 0,
  });

  return {
    db,
    storage,
    sdk,
    sent,
    hydrated,
    chats,
    photon,
    emitGroup: async (msg: Message) => watchers.onGroupMessage?.(msg),
    emitDirect: async (msg: Message) => watchers.onDirectMessage?.(msg),
    emitFromMe: async (msg: Message) => watchers.onFromMeMessage?.(msg),
  };
}

describe("Photon iMessage helpers", () => {
  it("normalizes Apple part-prefixed GUIDs and group IDs", () => {
    expect(normalizeGuid("p:0/ABCD-1234")).toBe("ABCD-1234");
    expect(normalizeGuid("bp:ABCD-1234")).toBe("ABCD-1234");
    expect(normalizeGuid("ABCD-1234")).toBe("ABCD-1234");
    expect(groupIdOf("iMessage;+;chat998877")).toBe("chat998877");
    expect(groupIdOf("any;+;chat998877")).toBe("chat998877");
    expect(cleanMessageText("\uFFFC  check this receipt \uFFFC")).toBe("check this receipt");
    expect(parseParticipant("+1 (555) 123-4567")).toBe("+15551234567");
    expect(parseParticipant("Sam@Example.COM")).toBe("sam@example.com");
    expect(reactionEmoji({ kind: "like", targetMessageId: "A", emoji: null, textRange: { location: 0, length: 0 }, isRemoved: false })).toBe("👍");
    expect(reactionEmoji({ kind: "emoji", targetMessageId: "A", emoji: "🔥", textRange: { location: 0, length: 0 }, isRemoved: false })).toBe("🔥");
    // Outgoing DM echoes where chat.db sets participant to focal's own account still resolve to the recipient's DM scope.
    expect(scopeOf({
      chatId: "iMessage;-;+18573357172",
      chatKind: "dm",
      participant: "investonfocal@icloud.com",
      isFromMe: true,
    })).toBe("dm:imessage:+18573357172");
  });
});

describe("createPhotonIMessage", () => {
  it("routes group messages, dedupes repeats, and verifies group membership", async () => {
    const h = makeHarness();
    const events: InboundEvent[] = [];
    await h.photon.start(async (event) => {
      events.push(event);
    });

    const msg = fakeMessage({ id: "MSG-A", text: "bluff that nvda pump" });
    await h.emitGroup(msg);
    await h.emitGroup(msg); // duplicate

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "message",
      eventId: "photon:msg:MSG-A",
      groupId: "chat123456",
      messageId: "MSG-A",
      handle: "+15551234567",
      text: "bluff that nvda pump",
      original: true,
      directed: true,
    });
    expect(await h.photon.verifyGroup("chat123456")).toBe(true);
    await h.photon.stop();
  });

  it("captures chat.db GUID on outbound send and links replies + 👍 tapbacks to that card", async () => {
    const h = makeHarness();
    const events: InboundEvent[] = [];
    await h.photon.start(async (event) => {
      events.push(event);
    });

    // Learn raw chat target from an incoming message first.
    await h.emitGroup(fakeMessage({ id: "MSG-0", text: "nvda rips" }));

    const sendPromise = h.photon.transport.send("chat123456", "long nvda. card's below.", {}, new AbortController().signal);
    // Simulate Messages.app writing the outgoing row to chat.db.
    await Promise.resolve();
    await h.emitFromMe(fakeMessage({ id: "CARD-GUID-99", isFromMe: true, text: "long nvda. card's below." }));

    const postedId = await sendPromise;
    expect(postedId).toBe("CARD-GUID-99");
    expect(h.sent[0]).toEqual({ to: "iMessage;+;chat123456", text: "long nvda. card's below." });

    // Inline reply to the card marks directed=true and maps replyTo to the card GUID.
    await h.emitGroup(fakeMessage({
      id: "REPLY-1",
      text: "call 20",
      threadRootMessageId: "p:0/CARD-GUID-99",
    }));
    expect(events.at(-1)).toMatchObject({
      kind: "message",
      messageId: "REPLY-1",
      replyTo: "CARD-GUID-99",
      directed: true,
    });

    // Real 👍 tapback add and remove on the card.
    await h.emitGroup(fakeMessage({
      id: "RXN-1",
      text: "Liked “long nvda. card's below.”",
      reaction: { kind: "like", targetMessageId: "p:0/CARD-GUID-99", emoji: null, textRange: { location: 0, length: 0 }, isRemoved: false },
    }));
    expect(events.at(-1)).toMatchObject({
      kind: "reaction",
      messageId: "CARD-GUID-99",
      emoji: "👍",
      added: true,
    });

    await h.emitGroup(fakeMessage({
      id: "RXN-2",
      text: "Removed a like",
      reaction: { kind: "like", targetMessageId: "bp:CARD-GUID-99", emoji: null, textRange: { location: 0, length: 0 }, isRemoved: true },
    }));
    expect(events.at(-1)).toMatchObject({
      kind: "reaction",
      messageId: "CARD-GUID-99",
      emoji: "👍",
      added: false,
    });

    await h.photon.stop();
  });

  it("takes a 1:1 chat as the member's DM: every text said to Bluff, its card acked, its 👍 a DM reaction", async () => {
    const h = makeHarness();
    const events: InboundEvent[] = [];
    await h.photon.start(async (event) => {
      events.push(event);
    });
    const dmChat = "iMessage;-;+15551234567";
    const dm = (overrides: Partial<Message>) => fakeMessage({ chatId: dmChat, chatKind: "dm", ...overrides });

    // No "bluff" in it, and still said to Bluff.
    await h.emitDirect(dm({ id: "DM-1", text: "sol rips this week" }));
    expect(events).toEqual([expect.objectContaining({
      kind: "message", groupId: "dm:imessage:+15551234567", chatKind: "dm", handle: "+15551234567",
      text: "sol rips this week", directed: true, directedText: "sol rips this week", original: true,
    })]);

    // The card goes back to the 1:1 chat, and its chat.db GUID is matched under the DM's scope.
    const sending = h.photon.transport.send("dm:imessage:+15551234567", "the card", {}, new AbortController().signal);
    await Promise.resolve();
    await h.emitFromMe(dm({ id: "DM-CARD", isFromMe: true, text: "the card" }));
    expect(await sending).toBe("DM-CARD");
    expect(h.sent.at(-1)).toEqual({ to: dmChat, text: "the card" });

    await h.emitDirect(dm({
      id: "DM-RXN", text: "Liked “the card”",
      reaction: { kind: "like", targetMessageId: "p:0/DM-CARD", emoji: null, textRange: { location: 0, length: 0 }, isRemoved: false },
    }));
    expect(events.at(-1)).toMatchObject({
      kind: "reaction", groupId: "dm:imessage:+15551234567", chatKind: "dm", messageId: "DM-CARD", emoji: "👍", added: true,
    });
    // A DM is never verified as a group, so no group's tab ever applies to it.
    expect(await h.photon.verifyGroup("dm:imessage:+15551234567")).toBe(false);
    await h.photon.stop();
  });

  it("sends to a DM's handle when this process hasn't seen the chat yet", async () => {
    const h = makeHarness();
    await h.photon.start(async () => {});
    await h.photon.transport.send("dm:imessage:+15559998888", "hi", {}, new AbortController().signal);
    expect(h.sent.at(-1)).toEqual({ to: "+15559998888", text: "hi" });
    await h.photon.stop();
  });

  it("hydrates WAL-delayed attachments, strips \\uFFFC, and marks media messages non-original", async () => {
    const h = makeHarness();
    const events: InboundEvent[] = [];
    await h.photon.start(async (event) => {
      events.push(event);
    });

    const attachment: Attachment = {
      id: "ATT-1",
      fileName: "receipt.jpg",
      localPath: "~/Library/Messages/Attachments/receipt.jpg",
      mimeType: "image/jpeg",
      uti: "public.jpeg",
      sizeBytes: 1024,
      transferStatus: "complete",
      isFromMe: false,
      isSticker: false,
      isSensitiveContent: false,
      altText: null,
      createdAt: new Date(1_700_000_000_000),
    };
    const provisional = fakeMessage({
      id: "MSG-PHOTO",
      text: "\uFFFC split this dinner",
      hasAttachments: true,
      attachments: [],
    });
    h.hydrated.set("MSG-PHOTO", { ...provisional, attachments: [attachment] });

    await h.emitGroup(provisional);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "message",
      text: "split this dinner",
      original: false,
    });
    const media = events[0]?.kind === "message" ? events[0].media : [];
    expect(media).toHaveLength(1);
    expect(media[0]!.mimeType).toBe("image/jpeg");
    expect(media[0]!.url).toMatch(/^file:\/\/.*Library\/Messages\/Attachments\/receipt\.jpg$/);

    await h.photon.stop();
  });

  it("ignores errors and retracted rows, takes a DM as a DM, and supports direct setup DMs", async () => {
    const h = makeHarness();
    const events: InboundEvent[] = [];
    await h.photon.start(async (event) => {
      events.push(event);
    });

    await h.emitGroup(fakeMessage({ id: "ERR-1", hasError: true }));
    await h.emitGroup(fakeMessage({ id: "RET-1", retractedAt: new Date() }));
    expect(events).toHaveLength(0);
    // A 1:1 chat is never a group: it's the member's DM, under its private scope.
    await h.emitGroup(fakeMessage({ id: "DM-1", chatKind: "dm", chatId: "iMessage;-;+15551234567" }));
    expect(events).toEqual([expect.objectContaining({ groupId: "dm:imessage:+15551234567", chatKind: "dm", directed: true })]);
    events.length = 0;

    await h.photon.transport.direct?.("+15559998888", "https://example.com/setup?t=abc");
    expect(h.sent.at(-1)).toEqual({ to: "+15559998888", text: "https://example.com/setup?t=abc" });

    // Falls back gracefully when onFromMeMessage doesn't arrive within sendAckTimeoutMs.
    const fallbackId = await h.photon.transport.send("chat123456", "hello", {}, new AbortController().signal);
    expect(fallbackId).toMatch(/^photon:sent:/);

    await h.photon.stop();
  });

  it("writes a temporary PNG attachment when SendOptions.imagePng is provided and cleans it up after send", async () => {
    const { existsSync } = await import("node:fs");
    const h = makeHarness();
    await h.photon.start(async () => {});
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await h.photon.transport.send("dm:imessage:+15559998888", "priced that", { imagePng: fakePng }, new AbortController().signal);
    const req = h.sent.at(-1);
    expect(req?.to).toBe("+15559998888");
    expect(req?.text).toBe("priced that");
    expect(req?.attachments).toHaveLength(1);
    const filePath = req!.attachments![0]!;
    expect(filePath).toMatch(/focal-card-.*\.png$/);
    // Temp file is cleaned up immediately after sdk.send resolves.
    await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(filePath)).toBe(false);
    await h.photon.stop();
  });
});
