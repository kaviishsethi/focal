import { z } from "zod";
import { handle } from "./handle.ts";

export const envelope = z.object({
  api_version: z.literal("v3"),
  webhook_version: z.literal("2026-02-03"),
  event_id: z.guid(),
  event_type: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
});

const timestamp = z.iso.datetime({ offset: true }).transform((value) => Date.parse(value));
const handleObject = z.object({ handle, is_me: z.boolean().optional() });
const part = z.looseObject({ type: z.string() });
const media = z.object({
  id: z.string(),
  url: z.string(),
  filename: z.string(),
  mime_type: z.string(),
  size_bytes: z.int().nonnegative(),
}).transform(({ id, url, filename, mime_type, size_bytes }) => ({
  id, url, filename, mimeType: mime_type, sizeBytes: size_bytes,
}));
const message = z.object({
  chat: z.object({
    id: z.string(),
    is_group: z.boolean().nullish(),
    owner_handle: handleObject.nullish(),
  }),
  id: z.string(),
  sender_handle: handleObject,
  parts: z.array(part),
  reply_to: z.object({ message_id: z.string() }).nullish(),
  sent_at: timestamp.nullish(),
});
const reaction = z.object({
  chat_id: z.string(),
  message_id: z.string(),
  reaction_id: z.string(),
  reaction_type: z.string(),
  part_index: z.int().nonnegative(),
  custom_emoji: z.string().nullish(),
  is_from_me: z.boolean(),
  from_handle: handleObject.nullish(),
  from: handle.optional(),
  reacted_at: timestamp,
});
const participant = z.object({
  chat_id: z.string(),
  participant: handleObject.nullish(),
  handle: handle.optional(),
  added_at: timestamp.optional(),
  removed_at: timestamp.optional(),
});

export type ChatEvent =
  | { type: "message.received"; chatId: string; isGroup: boolean | null; messageId: string;
      senderHandle: string; text: string; media: z.output<typeof media>[];
      /** Every part is text: no media, links or anything else. */
      textOnly: boolean;
      replyTo?: string; sentAt: number | null }
  | { type: "reaction.added" | "reaction.removed"; chatId: string; messageId: string;
      reactionId: string; reactionType: string; partIndex: number; emoji?: string;
      senderHandle: string; isFromMe: boolean; reactedAt: number }
  | { type: "participant.added" | "participant.removed"; chatId: string;
      participantHandle: string; at: number };

export interface ParsedEvent {
  event: ChatEvent;
  memberHandle?: string;
  receivingLine?: string;
  /** Bluff's own message, reaction or membership (is_me, is_from_me): recorded, never processed. */
  fromMe: boolean;
}

export function parseEvent({ event_type: type, data }: z.infer<typeof envelope>): ParsedEvent | undefined {
  switch (type) {
    case "message.received": {
      const { chat, id, sender_handle, parts, reply_to, sent_at } = message.parse(data);
      const text = parts.flatMap((item) => item.type === "text" || item.type === "link"
        ? [z.string().parse(item.value)] : []).join("\n");
      const fromMe = sender_handle.is_me === true;
      return {
        memberHandle: fromMe ? undefined : sender_handle.handle,
        receivingLine: chat.owner_handle?.handle,
        fromMe,
        event: {
          type, chatId: chat.id, isGroup: chat.is_group ?? null, messageId: id,
          senderHandle: sender_handle.handle, text,
          textOnly: parts.length > 0 && parts.every((item) => item.type === "text"),
          media: parts.filter((item) => item.type === "media").map((item) => media.parse(item)),
          replyTo: reply_to?.message_id, sentAt: sent_at ?? null,
        },
      };
    }
    case "reaction.added":
    case "reaction.removed": {
      const value = reaction.parse(data);
      const senderHandle = handle.parse(value.from_handle?.handle ?? value.from);
      return {
        memberHandle: value.is_from_me ? undefined : senderHandle,
        fromMe: value.is_from_me,
        event: {
          type, chatId: value.chat_id, messageId: value.message_id, reactionId: value.reaction_id,
          reactionType: value.reaction_type, partIndex: value.part_index, emoji: value.custom_emoji ?? undefined,
          senderHandle, isFromMe: value.is_from_me, reactedAt: value.reacted_at,
        },
      };
    }
    case "participant.added":
    case "participant.removed": {
      const value = participant.parse(data);
      const participantHandle = handle.parse(value.participant?.handle ?? value.handle);
      const at = type === "participant.added" ? value.added_at : value.removed_at;
      if (at === undefined) throw new Error("Missing participant event timestamp");
      return {
        memberHandle: value.participant?.is_me ? undefined : participantHandle,
        fromMe: value.participant?.is_me === true,
        event: { type, chatId: value.chat_id, participantHandle, at },
      };
    }
  }
}
