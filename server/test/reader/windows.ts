import { readFileSync } from "node:fs";
import { z } from "zod";
import { modelBelief } from "../../src/reader/types.ts";
import type { ChatWindow } from "../../src/reader/types.ts";

export const now = Date.parse("2026-12-02T15:00:00Z");

const labelled = z.object({
  members: z.record(z.string(), z.string()),
  windows: z.array(z.object({
    id: z.string(),
    split: z.enum(["train", "heldout"]),
    covers: z.string(),
    messages: z.array(z.object({ from: z.string(), text: z.string(), replyTo: z.number().int().optional() })).min(1),
    beliefs: z.array(modelBelief.pick({ subject: true, direction: true, horizon: true, confidence: true, tell: true })
      .extend({ from: z.string(), message: z.number().int(), alsoSubject: z.array(z.string()).optional() })),
  })),
});

export interface ExpectedBelief {
  memberId: string;
  messageId: string;
  subjects: string[];
  direction: string;
  horizon: string;
  confidence: string;
  tell: string | null;
}

export interface LabelledWindow {
  id: string;
  split: "train" | "heldout";
  covers: string;
  window: ChatWindow;
  expected: ExpectedBelief[];
}

// Messages are a minute apart, ending at `now`; ids are their 1-based positions.
export function loadWindows(): LabelledWindow[] {
  const data = labelled.parse(JSON.parse(readFileSync(new URL("windows.json", import.meta.url), "utf8")));
  const memberId = (name: string) => {
    const id = data.members[name];
    if (!id) throw new Error(`Unknown member ${name}`);
    return id;
  };
  return data.windows.map((labelledWindow) => {
    const count = labelledWindow.messages.length;
    return {
      id: labelledWindow.id,
      split: labelledWindow.split,
      covers: labelledWindow.covers,
      window: {
        groupId: `eval-${labelledWindow.id}`,
        messages: labelledWindow.messages.map((message, index) => ({
          messageId: String(index + 1),
          memberId: memberId(message.from),
          memberName: message.from,
          text: message.text,
          at: now - (count - 1 - index) * 60_000,
          ...(message.replyTo === undefined ? {} : { replyTo: String(message.replyTo) }),
        })),
      },
      expected: labelledWindow.beliefs.map((belief) => ({
        memberId: memberId(belief.from),
        messageId: String(belief.message),
        subjects: [belief.subject, ...(belief.alsoSubject ?? [])],
        direction: belief.direction,
        horizon: belief.horizon,
        confidence: belief.confidence,
        tell: belief.tell,
      })),
    };
  });
}
