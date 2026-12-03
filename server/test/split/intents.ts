import { readFileSync } from "node:fs";
import { z } from "zod";
import type { ChatWindow } from "../../src/reader/types.ts";
import { numberTokens, parseAmount, parsePercent } from "../../src/split/amount.ts";
import type { IntentRefusal, ModelIntent, Split, SplitIntent } from "../../src/split/types.ts";

const now = Date.parse("2026-12-02T15:00:00Z");

const labelled = z.object({
  members: z.record(z.string(), z.string()),
  splits: z.record(z.string(), z.object({
    source: z.enum(["chat", "receipt"]),
    payer: z.string(),
    members: z.array(z.string()),
    items: z.array(z.tuple([z.string(), z.string()])),
    claims: z.record(z.string(), z.array(z.string())),
  })),
  windows: z.array(z.object({
    id: z.string(),
    split: z.enum(["train", "heldout"]),
    covers: z.string(),
    openSplit: z.string().optional(),
    // The open split belongs to a different group than the chat.
    otherGroup: z.boolean().optional(),
    // People counted in on the open split whom nobody has named yet.
    openSeats: z.number().int().optional(),
    claims: z.record(z.string(), z.array(z.string())).optional(),
    // Minutes before the newest message; messages default to a minute apart.
    messages: z.array(z.object({
      from: z.string(), text: z.string(), replyTo: z.number().int().optional(), minutesAgo: z.number().optional(),
    })).min(1),
    expect: z.object({
      kind: z.enum(["start", "claim", "tip", "correction", "none"]),
      total: z.string().optional(),
      count: z.number().int().optional(),
      // Who code makes the payer: the author of the amount's message. The model doesn't return it.
      payer: z.string().optional(),
      members: z.array(z.string()).optional(),
      names: z.array(z.string()).optional(),
      claims: z.array(z.object({ item: z.string(), members: z.array(z.string()) })).optional(),
      tipPercent: z.string().optional(),
      tipAmount: z.string().optional(),
      add: z.array(z.string()).optional(),
      remove: z.array(z.string()).optional(),
      close: z.boolean().optional(),
      // The rejection code must give a correct read of this window. The fields above are that read.
      reject: z.string().optional(),
      // With reject "other_payer": who the window says paid, when that is one member.
      paidBy: z.string().optional(),
    }),
  })),
});

export interface LabelledIntent {
  id: string;
  split: "train" | "heldout";
  covers: string;
  window: ChatWindow;
  openSplit?: Split;
  names: Map<string, string>;
  // What a correct read of the window is, as the model returns it.
  read: ModelIntent;
  // What code must make of that read: the validated intent (messageIds aside), or the rejection Bluff asks from.
  outcome: { intent: SplitIntent } | IntentRefusal;
}

function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`Bad label: ${what}`);
  return value;
}

// Messages are a minute apart unless a window says otherwise, ending at `now`; ids are their 1-based positions. Items
// in a row with the same label are units of one receipt line.
export function loadIntents(): LabelledIntent[] {
  const data = labelled.parse(JSON.parse(readFileSync(new URL("intents.json", import.meta.url), "utf8")));
  const id = (name: string) => must(data.members[name], `member ${name}`);
  const ids = (names: readonly string[] = []) => names.map(id);
  const names = new Map(Object.entries(data.members).map(([name, memberId]) => [memberId, name]));
  const amount = (text: string | undefined) => (text === undefined ? null : must(parseAmount(text), `amount ${text}`));

  return data.windows.map((labelledWindow) => {
    const count = labelledWindow.messages.length;
    const fixture = labelledWindow.openSplit === undefined ? undefined : must(data.splits[labelledWindow.openSplit], labelledWindow.openSplit);
    const claims = Object.fromEntries(Object.entries(labelledWindow.claims ?? fixture?.claims ?? {}).map(([item, names]) => [item, ids(names)]));
    const items = (fixture?.items ?? []).map(([label, price], index) => ({ id: String(index + 1), line: 0, label, amount: must(parseAmount(price), price) }));
    items.forEach((item, index) => {
      const before = items[index - 1];
      item.line = before === undefined ? 0 : before.line + (before.label === item.label ? 0 : 1);
    });
    const total = items.reduce((sum, item) => sum + item.amount, 0n);
    const groupId = `eval-${labelledWindow.id}`;
    const openSplit: Split | undefined = fixture && {
      id: `eval-${labelledWindow.openSplit}`, groupId: labelledWindow.otherGroup ? "eval-other-group" : groupId, revision: 1,
      source: fixture.source, payerId: id(fixture.payer), memberIds: ids(fixture.members),
      mode: Object.keys(claims).length ? "itemised" : "even", openSeats: labelledWindow.openSeats ?? 0, items, claims, tax: 0n, tip: 0n, tipBps: null,
      fees: 0n, total, merchant: null, sourceMessageId: "earlier",
    };
    const want = labelledWindow.expect;
    const newest = labelledWindow.messages.at(-1);
    const sources = [String(count), ...(newest?.replyTo === undefined ? [] : [String(newest.replyTo)])];
    const countText = want.count === undefined ? null
      : labelledWindow.messages.flatMap((message) => numberTokens(message.text))
        .find((token) => token.kind === "count" && token.value === BigInt(want.count ?? 0))?.text ?? String(want.count);
    const read: ModelIntent = {
      kind: want.kind, messageIds: want.kind === "none" ? [] : sources, total: want.total ?? null, count: countText,
      memberIds: ids(want.kind === "correction" ? want.add : want.members),
      names: want.names ?? [], removeMemberIds: ids(want.remove),
      claims: (want.claims ?? []).map((entry) => ({ itemId: entry.item, memberIds: ids(entry.members) })),
      tipPercent: want.tipPercent ?? null, tipAmount: want.tipAmount ?? null, closeSeats: want.close ?? false,
    };
    let outcome: LabelledIntent["outcome"];
    if (want.reject === "other_payer") {
      outcome = { rejection: "other_payer", paidBy: want.paidBy === undefined ? null : id(want.paidBy) };
    } else if (want.reject !== undefined) {
      outcome = { rejection: want.reject as Exclude<IntentRefusal["rejection"], "other_payer" | "ambiguous_member"> };
    } else {
      const tip = want.tipPercent !== undefined ? { bps: must(parsePercent(want.tipPercent), "tip") }
        : want.tipAmount !== undefined ? { amount: must(parseAmount(want.tipAmount), "tip") } : null;
      const intent: SplitIntent =
        want.kind === "start" ? {
          kind: "start", messageIds: [], sourceMessageId: null, payerId: id(must(want.payer, "payer")), memberIds: ids(want.members),
          names: want.names ?? [], count: want.count ?? null, total: amount(want.total), tip,
        }
        : want.kind === "claim" ? { kind: "claim", messageIds: [], revision: 1, claims: read.claims }
        : want.kind === "tip" ? { kind: "tip", messageIds: [], revision: 1, tip: must(tip ?? undefined, "tip") }
        : want.kind === "correction" ? {
          kind: "correction", messageIds: [], revision: 1, add: ids(want.add), remove: ids(want.remove), total: amount(want.total),
          close: want.close ?? false,
        }
        : { kind: "none" };
      outcome = { intent };
    }

    return {
      id: labelledWindow.id,
      split: labelledWindow.split,
      covers: labelledWindow.covers,
      window: {
        groupId,
        messages: labelledWindow.messages.map((message, index) => ({
          messageId: String(index + 1),
          memberId: id(message.from),
          memberName: message.from,
          text: message.text,
          at: now - (message.minutesAgo ?? count - 1 - index) * 60_000,
          ...(message.replyTo === undefined ? {} : { replyTo: String(message.replyTo) }),
        })),
      },
      ...(openSplit ? { openSplit } : {}),
      names,
      read,
      outcome,
    };
  });
}

// Compares what moves money for each kind, ignoring order and the message ids.
export function intentFields(intent: SplitIntent): Record<string, string> {
  const set = (values: readonly string[]) => [...new Set(values)].sort().join(",");
  const tip = (value: { bps: bigint } | { amount: bigint } | null) =>
    value === null ? "none" : "bps" in value ? `${value.bps}bps` : `$${value.amount}`;
  switch (intent.kind) {
    case "none":
      return {};
    case "start":
      return {
        total: String(intent.total), count: String(intent.count), payer: intent.payerId,
        members: set(intent.memberIds.filter((member) => member !== intent.payerId)),
        names: set(intent.names.map((name) => name.toLowerCase())), tip: tip(intent.tip),
      };
    case "claim":
      return { claims: set(intent.claims.map((entry) => `${entry.itemId}:${set(entry.memberIds)}`)) };
    case "tip":
      return { tip: tip(intent.tip) };
    case "correction":
      return { add: set(intent.add), remove: set(intent.remove), total: String(intent.total), close: String(intent.close) };
  }
}
