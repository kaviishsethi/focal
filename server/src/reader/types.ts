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

// What the model returns for each belief, before code validates it.
export const modelBelief = z.object({
  memberId: z.string(),
  quoteMessageId: z.string(),
  threadMessageIds: z.array(z.string()),
  quote: z.string(),
  subject: z.string(),
  direction: z.enum(["up", "down"]),
  horizon: z.enum(horizons),
  confidence: z.enum(confidences),
  tell: z.string().nullable(),
});
export type ModelBelief = z.infer<typeof modelBelief>;

export const modelOutput = z.object({ beliefs: z.array(modelBelief) });

export type DropReason =
  | "malformed" | "unknown_member" | "unknown_message" | "wrong_member" | "empty_field"
  | "quote_not_in_message" | "tell_not_in_quote" | "duplicate";

// Carries ids only, never chat text, so it is safe to log.
export interface Drop {
  index: number;
  reason: DropReason;
  messageId?: string;
}
