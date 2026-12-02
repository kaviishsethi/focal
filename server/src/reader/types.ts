import { z } from "zod";
import { config } from "../basket/config.ts";
import type { Confidence, Horizon } from "../basket/types.ts";

export interface ChatMessage {
  messageId: string;
  memberId: string;
  memberName: string;
  text: string;
  at: number;
  replyTo?: string;
}

export interface ChatWindow {
  groupId: string;
  messages: readonly ChatMessage[];
}

const horizons = Object.keys(config.horizons) as [Horizon, ...Horizon[]];
const confidences = Object.keys(config.confidenceBps) as [Confidence, ...Confidence[]];

// What the model returns for each belief, before code validates it. One flat shape keeps the schema strict;
// fields of the other kind are null and ignored.
export const modelBelief = z.object({
  kind: z.enum(["price", "event"]),
  memberId: z.string(),
  quoteMessageId: z.string(),
  threadMessageIds: z.array(z.string()),
  quote: z.string(),
  subject: z.string().nullable(),
  ticker: z.string().nullable(),
  assetClass: z.enum(["crypto", "equity", "commodity", "fx", "other"]).nullable(),
  direction: z.enum(["up", "down"]).nullable(),
  claim: z.string().nullable(),
  stance: z.enum(["yes", "no"]).nullable(),
  topics: z.array(z.string()),
  horizon: z.enum(horizons),
  confidence: z.enum(confidences),
  tell: z.string().nullable(),
});
export type ModelBelief = z.infer<typeof modelBelief>;

export const modelOutput = z.object({ beliefs: z.array(modelBelief) });

export type DropReason =
  | "malformed" | "unknown_member" | "unknown_message" | "wrong_member" | "empty_field"
  | "quote_not_in_message" | "tell_not_in_quote" | "too_many_topics" | "duplicate";

// Carries ids only, never chat text, so it is safe to log.
export interface Drop {
  index: number;
  reason: DropReason;
  messageId?: string;
}
