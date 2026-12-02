import { z } from "zod";

// Money is integer micro-USD; every amount here is a whole number of cents.
export interface Item {
  id: string;
  label: string;
  amount: bigint;
}

export interface Split {
  id: string;
  groupId: string;
  // The member who paid the bill and gets paid back.
  payerId: string;
  memberIds: string[];
  // "even": every item is shared by every member and open seat. "itemised": each member pays the items they claimed.
  mode: "even" | "itemised";
  // Even splits only: people counted in ("split 4") whom nobody has named yet.
  openSeats: number;
  items: Item[];
  // Item id to the members who had it; one item can be shared by several.
  claims: Record<string, string[]>;
  tax: bigint;
  tip: bigint;
  fees: bigint;
  total: bigint;
  merchant: string | null;
}

export interface Share {
  memberId: string;
  amount: bigint;
}

export interface Allocation {
  shares: Share[];
  // Unclaimed items and open seats, with their part of tax, tip and fees. Never spread over the members.
  unassigned: bigint;
  unclaimedItemIds: string[];
}

export interface ReceiptLine {
  label: string;
  quantity: number;
  amount: bigint;
}

export interface Receipt {
  merchant: string | null;
  items: ReceiptLine[];
  subtotal: bigint | null;
  tax: bigint;
  tip: bigint;
  fees: bigint;
  total: bigint;
}

export type ReceiptRejection =
  | "unreadable" | "not_usd" | "bad_amount" | "no_items" | "no_total" | "items_off_subtotal" | "parts_off_total";

export type Tip = { bps: bigint } | { amount: bigint };

export type SplitIntent =
  | { kind: "none" }
  // names: people said to be in the split who have no member id in the window yet; they hold open seats.
  | { kind: "start"; messageIds: string[]; payerId: string; memberIds: string[]; names: string[]; count: number | null;
      total: bigint | null; tip: Tip | null }
  | { kind: "claim"; messageIds: string[]; claims: { itemId: string; memberIds: string[] }[] }
  | { kind: "tip"; messageIds: string[]; tip: Tip }
  | { kind: "correction"; messageIds: string[]; add: string[]; remove: string[]; total: bigint | null };

export type IntentRejection =
  | "malformed" | "unknown_message" | "not_newest" | "unknown_member" | "amount_not_in_message" | "bad_amount"
  | "bad_count" | "no_open_split" | "unknown_item" | "nothing_to_do";

// What the model returns, before code validates it. Amounts are copied as written and parsed by code.
export const modelReceipt = z.object({
  legible: z.boolean(),
  merchant: z.string().nullable(),
  currency: z.string().nullable(),
  items: z.array(z.object({ label: z.string(), quantity: z.number().int(), amount: z.string() })),
  subtotal: z.string().nullable(),
  // Every printed tax or fee line, so code does the adding.
  tax: z.array(z.string()),
  tip: z.string().nullable(),
  fees: z.array(z.string()),
  total: z.string().nullable(),
});
export type ModelReceipt = z.infer<typeof modelReceipt>;

export const modelIntent = z.object({
  kind: z.enum(["start", "claim", "tip", "correction", "none"]),
  messageIds: z.array(z.string()),
  total: z.string().nullable(),
  count: z.string().nullable(),
  payerId: z.string().nullable(),
  memberIds: z.array(z.string()),
  names: z.array(z.string()),
  removeMemberIds: z.array(z.string()),
  claims: z.array(z.object({ itemId: z.string(), memberIds: z.array(z.string()) })),
  tipPercent: z.string().nullable(),
  tipAmount: z.string().nullable(),
});
export type ModelIntent = z.infer<typeof modelIntent>;

export const modelIntentOutput = z.object({ intent: modelIntent });
