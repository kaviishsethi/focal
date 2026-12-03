import { z } from "zod";

// Money is integer micro-USD; every amount here is a whole number of cents.
export interface Item {
  id: string;
  // The receipt line this unit is from. Units of one line are interchangeable: a claim of "a miso soup" takes any
  // unclaimed one, and the line's total is shared out as a whole, never unit by unit.
  line: number;
  label: string;
  amount: bigint;
}

export interface Split {
  id: string;
  groupId: string;
  // Goes up by one on every change, so requests from an older state can be told apart and refused.
  revision: number;
  // Where the bill came from, recorded at the start and never inferred.
  source: "chat" | "receipt";
  // The member who paid the bill and gets paid back: the author of the message the amount came from, or the member who
  // posted the receipt. Never read from what the chat says about who paid.
  payerId: string;
  memberIds: string[];
  // "even": every item is shared by every member and open seat. "itemised": each member pays the items they claimed.
  mode: "even" | "itemised";
  // People counted in ("split 4") whom nobody has named yet. Each holds a seat like a member's; a claim never fills one.
  openSeats: number;
  items: Item[];
  // Item id to the members who had it; one item can be shared by several.
  claims: Record<string, string[]>;
  tax: bigint;
  tip: bigint;
  // A percent tip, kept so a corrected bill recomputes it; null when the tip is a fixed amount or none.
  tipBps: bigint | null;
  fees: bigint;
  total: bigint;
  // The merchant printed on the receipt: the only thing Bluff ever says the bill was for.
  merchant: string | null;
  // The message the amount came from: the chat message with the amount, the receipt's message, or the payer's latest
  // correction of the amount. Bluff posts the readback and every share line as a reply to it, so everyone sees the exact
  // words the bill came from instead of Bluff's reading of them.
  sourceMessageId: string;
}

// Bluff's record of a member of the group: the display name it says, and the handle (phone number or email) the
// member chats from, which tells apart two members with the same name.
export interface MemberRecord {
  name: string;
  handle: string;
}

export interface Share {
  memberId: string;
  amount: bigint;
}

export interface Allocation {
  shares: Share[];
  // Each open seat's share, in seat order.
  seats: bigint[];
  // Open seats plus unclaimed items, with their part of tax, tip and fees. Never spread over the members.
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

// A receipt as it was posted in the chat: the read, the message carrying the photo and the member who posted it, who
// is the split's payer.
export interface PostedReceipt {
  receipt: Receipt;
  messageId: string;
  memberId: string;
}

export type ReceiptRejection =
  | "unreadable" | "not_usd" | "bad_amount" | "no_items" | "no_total" | "items_off_subtotal" | "parts_off_total" | "over_limit";

export type Tip = { bps: bigint } | { amount: bigint };

// A change to an open split carries `revision`: the revision of the split it was read against. It applies only to that
// revision, so an intent read from an older snapshot is refused (stale_split) instead of replayed onto a newer one.
export type SplitIntent =
  | { kind: "none" }
  // payerId: the author of sourceMessageId, the message the amount came from, or of the newest message when the chat
  // says no amount (a receipt then supplies it). names: people said to be in the split who have no member id in the
  // window yet; they hold open seats. leftOut: a source's words leave someone out or may ("not jo", "without jo",
  // "jo's out"), whether or not Bluff knows who; a bare count then never seats the recent speakers.
  | { kind: "start"; messageIds: string[]; sourceMessageId: string | null; payerId: string; memberIds: string[];
      names: string[]; count: number | null; total: bigint | null; tip: Tip | null; leftOut?: true }
  | { kind: "claim"; messageIds: string[]; revision: number; claims: { itemId: string; memberIds: string[] }[] }
  | { kind: "tip"; messageIds: string[]; revision: number; tip: Tip }
  // close: "it was just us" or "that's everyone" closes the open seats. messageIds is the correction's one message, which
  // becomes the split's sourceMessageId when it restates the amount.
  | { kind: "correction"; messageIds: string[]; revision: number; add: string[]; remove: string[]; total: bigint | null;
      close: boolean };

// other_payer: the message says someone other than the payer paid. not_payer: someone other than the split's payer
// restated its amount.
export type IntentRejection =
  | "malformed" | "unknown_message" | "not_newest" | "no_action" | "negated" | "unknown_member" | "member_not_named"
  | "other_payer" | "not_payer" | "amount_not_in_message" | "ambiguous_amount" | "number_omitted"
  | "bad_amount" | "over_limit" | "bad_count" | "no_open_split" | "wrong_group" | "unknown_item" | "item_not_named"
  | "ambiguous_item" | "receipt_total" | "nothing_to_do" | "stale_split" | "ambiguous_member";

// A refused read. other_payer carries who the message says paid, when that is exactly one member (else null), so
// Bluff can ask them to say the amount themselves. ambiguous_member carries the members a name could be (two mayas),
// so Bluff can ask which.
export type IntentRefusal =
  | { rejection: Exclude<IntentRejection, "other_payer" | "ambiguous_member"> }
  | { rejection: "other_payer"; paidBy: string | null }
  | { rejection: "ambiguous_member"; memberIds: string[] };

// draft: Bluff has posted its readback of this revision. confirmed: the payer confirmed that readback. settling: the
// shares are open. settled: every share is paid. Any change to the split returns it to draft.
export type SplitStatus = "draft" | "confirmed" | "settling" | "settled";

// Where a split lives: the chat app and the group on it. A message ID means something only inside one scope (Telegram
// numbers messages per chat), so every posted target and every lookup carries one.
export interface ChatScope {
  app: string;
  groupId: string;
}

// A member's tapback on, or reply to, one of Bluff's messages, as the chat transport reports it.
export type ChatReaction =
  | { kind: "tapback"; memberId: string; messageId: string; reaction: string; emoji?: string }
  | { kind: "reply"; memberId: string; replyTo: string; text: string };

// A member confirmed their own line: Bluff may move this amount from their Bluff wallet. The transfer runs later,
// elsewhere, and only while this revision is still the split's current one.
export interface ShareConfirmation {
  memberId: string;
  splitId: string;
  revision: number;
  amount: bigint;
}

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
  memberIds: z.array(z.string()),
  names: z.array(z.string()),
  removeMemberIds: z.array(z.string()),
  claims: z.array(z.object({ itemId: z.string(), memberIds: z.array(z.string()) })),
  tipPercent: z.string().nullable(),
  tipAmount: z.string().nullable(),
  closeSeats: z.boolean(),
});
export type ModelIntent = z.infer<typeof modelIntent>;

export const modelIntentOutput = z.object({ intent: modelIntent });
