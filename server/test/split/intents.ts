import { readFileSync } from "node:fs";
import { z } from "zod";
import type { ChatWindow } from "../../src/reader/types.ts";
import { parseAmount, parsePercent } from "../../src/split/amount.ts";
import type { Split, SplitIntent } from "../../src/split/types.ts";

const now = Date.parse("2026-12-02T15:00:00Z");

const labelled = z.object({
  members: z.record(z.string(), z.string()),
  splits: z.record(z.string(), z.object({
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
    claims: z.record(z.string(), z.array(z.string())).optional(),
    messages: z.array(z.object({ from: z.string(), text: z.string(), replyTo: z.number().int().optional() })).min(1),
    expect: z.object({
      kind: z.enum(["start", "claim", "tip", "correction", "none"]),
      total: z.string().optional(),
      count: z.number().int().optional(),
      payer: z.string().optional(),
      members: z.array(z.string()).optional(),
      names: z.array(z.string()).optional(),
      claims: z.array(z.object({ item: z.string(), members: z.array(z.string()) })).optional(),
      tipPercent: z.string().optional(),
      tipAmount: z.string().optional(),
      add: z.array(z.string()).optional(),
      remove: z.array(z.string()).optional(),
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
  // The validated intent a perfect read gives, without messageIds.
  expected: SplitIntent;
}

function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`Bad label: ${what}`);
  return value;
}

// Messages are a minute apart, ending at `now`; ids are their 1-based positions.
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
    const items = (fixture?.items ?? []).map(([label, price], index) => ({ id: String(index + 1), label, amount: must(parseAmount(price), price) }));
    const total = items.reduce((sum, item) => sum + item.amount, 0n);
    const openSplit: Split | undefined = fixture && {
      id: `eval-${labelledWindow.openSplit}`, groupId: `eval-${labelledWindow.id}`, payerId: id(fixture.payer), memberIds: ids(fixture.members),
      mode: Object.keys(claims).length ? "itemised" : "even", openSeats: 0, items, claims, tax: 0n, tip: 0n, fees: 0n, total, merchant: null,
    };
    const want = labelledWindow.expect;
    const tip = want.tipPercent !== undefined ? { bps: must(parsePercent(want.tipPercent), "tip") }
      : want.tipAmount !== undefined ? { amount: must(parseAmount(want.tipAmount), "tip") } : null;
    const expected: SplitIntent =
      want.kind === "start" ? {
        kind: "start", messageIds: [], payerId: id(must(want.payer, "payer")), memberIds: ids(want.members),
        names: want.names ?? [], count: want.count ?? null, total: amount(want.total), tip,
      }
      : want.kind === "claim" ? { kind: "claim", messageIds: [], claims: must(want.claims, "claims").map((entry) => ({ itemId: entry.item, memberIds: ids(entry.members) })) }
      : want.kind === "tip" ? { kind: "tip", messageIds: [], tip: must(tip ?? undefined, "tip") }
      : want.kind === "correction" ? { kind: "correction", messageIds: [], add: ids(want.add), remove: ids(want.remove), total: amount(want.total) }
      : { kind: "none" };

    return {
      id: labelledWindow.id,
      split: labelledWindow.split,
      covers: labelledWindow.covers,
      window: {
        groupId: `eval-${labelledWindow.id}`,
        messages: labelledWindow.messages.map((message, index) => ({
          messageId: String(index + 1),
          memberId: id(message.from),
          memberName: message.from,
          text: message.text,
          at: now - (count - 1 - index) * 60_000,
          ...(message.replyTo === undefined ? {} : { replyTo: String(message.replyTo) }),
        })),
      },
      ...(openSplit ? { openSplit } : {}),
      names,
      expected,
    };
  });
}

// Compares what matters for each kind, ignoring order and the message ids.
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
      return { add: set(intent.add), remove: set(intent.remove), total: String(intent.total) };
  }
}
