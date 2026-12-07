// messages.dev's webhook deliveries, parsed into the events the inbox stores. Every delivery is
// { event, data, timestamp, delivery_id }; a redelivery has a new delivery ID but the same object, so
// events are keyed by the object's own ID (msg_…, rxn_…), never by the delivery.
import { z } from "zod";
import { handle } from "./handle.ts";

export const envelope = z.object({
  event: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
  timestamp: z.number(),
  delivery_id: z.string().optional(),
});

const prefixed = (prefix: string) => z.string().regex(new RegExp(`^${prefix}[A-Za-z0-9_-]+$`));
const messageId = prefixed("msg_");
const chatId = prefixed("cht_");
const sentAt = z.number().int().nonnegative();
const attachment = z.object({
  filename: z.string().nullish(),
  mime_type: z.string().nullish(),
  size: z.number().nullish(),
  url: z.string().nullish(),
});
const message = z.object({
  id: messageId,
  chat_id: chatId,
  guid: z.string().min(1),
  sender: z.string().nullish(),
  text: z.string().nullish(),
  attachments: z.array(attachment).default([]),
  is_from_me: z.boolean(),
  is_audio_message: z.boolean().nullish(),
  sent_at: sentAt,
  outbox_id: z.string().nullish(),
  reply_to_guid: z.string().nullish(),
});
const reaction = z.object({
  id: prefixed("rxn_"),
  message_id: z.string().min(1),
  chat_id: chatId,
  type: z.string(),
  sender: z.string().nullish(),
  is_from_me: z.boolean(),
  added: z.boolean(),
  sent_at: sentAt,
});

export interface Media {
  url: string;
  mimeType: string;
}

export type ChatEvent =
  | { type: "message.received"; chatId: string; messageId: string; guid: string; senderHandle: string;
      text: string; media: Media[];
      /** The member's typed words alone: text, with no attachment and not a voice memo. */
      textOnly: boolean;
      /** The replied-to message's iMessage GUID, which the transport maps to its msg_ ID. */
      replyToGuid?: string; sentAt: number }
  | { type: "reaction.added" | "reaction.removed"; chatId: string;
      /** The message reacted to: a msg_ ID, or a GUID the transport maps to one. */
      messageId: string; reactionId: string; reactionType: string; senderHandle: string; added: boolean;
      sentAt: number };

/** A message on Bluff's line, from either side: what maps a GUID, and one of Bluff's outbox items, to its msg_ ID. */
export interface LineMessage {
  messageId: string;
  guid: string;
  chatId: string;
  fromMe: boolean;
  /** The obx_ item it was sent from, on Bluff's own messages. */
  outboxId?: string;
  sentAt: number;
}

export interface ParsedEvent {
  /** The object's own ID: a message's msg_ ID, or a reaction's rxn_ ID with whether it was added. */
  eventId: string;
  /** Bluff's own message or reaction (is_from_me): recorded, never processed. */
  event?: ChatEvent;
  message?: LineMessage;
  memberHandle?: string;
}

/** A supported delivery as the inbox stores it, or undefined for an event Bluff doesn't take. Throws on a malformed one. */
export function parseEvent({ event: type, data }: z.infer<typeof envelope>): ParsedEvent | undefined {
  switch (type) {
    case "message.received":
    case "message.sent": {
      const value = message.parse(data);
      const line: LineMessage = {
        messageId: value.id, guid: value.guid, chatId: value.chat_id, fromMe: value.is_from_me,
        outboxId: value.outbox_id ?? undefined, sentAt: value.sent_at,
      };
      if (value.is_from_me) return { eventId: value.id, message: line };
      if (type === "message.sent") throw new Error("A message.sent that isn't focal's");
      const senderHandle = handle.parse(value.sender);
      const media = value.attachments.flatMap(({ url, mime_type }) => url && mime_type ? [{ url, mimeType: mime_type }] : []);
      return {
        eventId: value.id, message: line, memberHandle: senderHandle,
        event: {
          type, chatId: value.chat_id, messageId: value.id, guid: value.guid, senderHandle, text: value.text ?? "", media,
          textOnly: typeof value.text === "string" && value.text !== "" && value.attachments.length === 0
            && value.is_audio_message !== true,
          replyToGuid: value.reply_to_guid ?? undefined, sentAt: value.sent_at,
        },
      };
    }
    case "reaction.added":
    case "reaction.removed": {
      const value = reaction.parse(data);
      if (value.added !== (type === "reaction.added")) throw new Error("A reaction whose added flag contradicts its event");
      // Added and removed are told apart in case messages.dev keeps one rxn_ ID for both.
      const eventId = `${value.id}:${value.added ? "added" : "removed"}`;
      if (value.is_from_me) return { eventId };
      const senderHandle = handle.parse(value.sender);
      return {
        eventId, memberHandle: senderHandle,
        event: {
          type, chatId: value.chat_id, messageId: value.message_id, reactionId: value.id, reactionType: value.type,
          senderHandle, added: value.added, sentAt: value.sent_at,
        },
      };
    }
  }
}
