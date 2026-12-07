import { createHash } from "node:crypto";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { ResponseUsage } from "openai/resources/responses/responses";
import { z } from "zod";
import { findAsset } from "../basket/instruments.ts";
import type { Belief } from "../basket/types.ts";
import { openAiServiceTier, readerConfig } from "./config.ts";
import { instructions, newYorkDate, renderInput, toPromptMessages } from "./prompt.ts";
import { modelBelief, modelOutput } from "./types.ts";
import type { ChatWindow, Drop, DropReason } from "./types.ts";

export type BeliefClient = Pick<OpenAI, "responses">;

export interface ReaderDeps {
  client?: BeliefClient;
  model?: string;
}

export interface Reading {
  beliefs: Belief[];
  drops: Drop[];
  usage: ResponseUsage | null;
}

let defaultClient: OpenAI | undefined;

// Known assets key on their symbol, so a re-read that says "NVDA" instead of "NVIDIA" keeps the same id.
// An event belief keys on its message, stance and whole topic set: a re-read may word the claim differently, but two
// different takes in one message ("OpenAI IPOs and the Fed cuts") keep their own ids, even when they share a topic.
export function beliefId(groupId: string, quoteMessageId: string, key: string, side: string): string {
  const hashed = JSON.stringify([groupId, quoteMessageId, findAsset(key) ?? key.trim().toLowerCase(), side]);
  return createHash("sha256").update(hashed).digest("hex").slice(0, 32);
}

const blank = (text: string | null) => text !== null && !text.trim();
// Normalised topics (lowercased, alphanumerics only), deduplicated and sorted; topics that normalise to nothing are left out.
export function topicKeys(topics: readonly string[]): string[] {
  return [...new Set(topics.map((topic) => topic.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")))]
    .filter(Boolean).sort();
}

// Fail closed: anything the model got wrong is dropped, never repaired.
export function toBeliefs(output: unknown, window: ChatWindow): { beliefs: Belief[]; drops: Drop[] } {
  const shape = z.object({ beliefs: z.array(z.unknown()) }).safeParse(output);
  if (!shape.success) throw new Error("Belief read returned the wrong shape");
  const items = shape.data.beliefs;
  const messages = new Map(window.messages.map((message) => [message.messageId, message]));
  const members = new Set(window.messages.map((message) => message.memberId));
  const beliefs: Belief[] = [];
  const drops: Drop[] = [];

  items.forEach((item, index) => {
    const drop = (reason: DropReason, messageId?: string) =>
      drops.push({ index, reason, ...(messageId === undefined ? {} : { messageId }) });
    const parsed = modelBelief.safeParse(item);
    if (!parsed.success) return drop("malformed");
    const read = parsed.data;
    if (!members.has(read.memberId)) return drop("unknown_member");
    const message = messages.get(read.quoteMessageId);
    if (!message || read.threadMessageIds.some((id) => !messages.has(id))) return drop("unknown_message");
    if (message.memberId !== read.memberId) return drop("wrong_member", message.messageId);
    const { subject, ticker, assetClass, direction, claim, stance, topics } = read;
    const fields = read.kind === "price"
      ? subject !== null && assetClass !== null && direction !== null
        && { kind: "price" as const, subject, ticker, assetClass, direction }
      : claim !== null && stance !== null && { kind: "event" as const, claim, stance, topics };
    if (!fields) return drop("malformed", message.messageId);
    const emptyKindField = fields.kind === "price"
      ? !fields.subject.trim() || blank(fields.ticker)
      : !fields.claim.trim() || !fields.topics.length || fields.topics.some((topic) => !topic.trim());
    if (!read.quote.trim() || blank(read.tell) || emptyKindField) return drop("empty_field", message.messageId);
    if (fields.kind === "event" && fields.topics.length > readerConfig.maxTopics) {
      return drop("too_many_topics", message.messageId);
    }
    if (!message.text.includes(read.quote)) return drop("quote_not_in_message", message.messageId);
    if (read.tell !== null && !read.quote.includes(read.tell)) return drop("tell_not_in_quote", message.messageId);

    const id = fields.kind === "price"
      ? beliefId(window.groupId, message.messageId, findAsset(fields.subject) ?? fields.ticker ?? fields.subject, fields.direction)
      : beliefId(window.groupId, message.messageId, `event:${JSON.stringify(topicKeys(fields.topics))}`, fields.stance);
    if (beliefs.some((belief) => belief.id === id)) return drop("duplicate", message.messageId);
    const base = {
      id,
      groupId: window.groupId,
      memberId: read.memberId,
      messageIds: [message.messageId, ...new Set(read.threadMessageIds.filter((id) => id !== message.messageId))],
      quote: read.quote,
      horizon: read.horizon,
      confidence: read.confidence,
      tell: read.tell,
      at: message.at,
    };
    beliefs.push({ ...base, ...fields });
  });
  return { beliefs, drops };
}

// Throws when the read itself failed, so callers can tell "nothing believed" from "nothing read".
export async function readWindow(window: ChatWindow, now: number, deps: ReaderDeps = {}): Promise<Reading> {
  if (window.messages.length === 0) return { beliefs: [], drops: [], usage: null };
  const client = deps.client ?? (defaultClient ??= new OpenAI());
  const serviceTier = openAiServiceTier();
  const response = await client.responses.create({
    model: deps.model ?? readerConfig.model,
    instructions,
    input: renderInput(toPromptMessages(window.messages, now), newYorkDate(now)),
    reasoning: { effort: readerConfig.reasoningEffort },
    text: { format: zodTextFormat(modelOutput, "beliefs") },
    max_output_tokens: readerConfig.maxOutputTokens,
    prompt_cache_key: readerConfig.promptCacheKey,
    ...(serviceTier ? { service_tier: serviceTier } : {}),
    store: false,
  }, { timeout: readerConfig.timeoutMs });

  if (response.status !== "completed") {
    throw new Error(`Belief read ${response.status}: ${response.incomplete_details?.reason ?? "no reason given"}`);
  }
  const refused = response.output.some((item) =>
    item.type === "message" && item.content.some((part) => part.type === "refusal"));
  if (refused) throw new Error("Belief read refused");
  let output: unknown;
  try {
    output = JSON.parse(response.output_text);
  } catch {
    throw new Error("Belief read returned invalid JSON");
  }
  return { ...toBeliefs(output, window), usage: response.usage ?? null };
}

export async function readBeliefs(window: ChatWindow, now: number, deps: ReaderDeps = {}): Promise<Belief[]> {
  const { beliefs, drops } = await readWindow(window, now, deps);
  for (const drop of drops) console.warn("belief dropped", { groupId: window.groupId, ...drop });
  return beliefs;
}
