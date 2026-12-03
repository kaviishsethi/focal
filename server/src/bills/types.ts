// Money is integer micro-USD.

// A bill: one member owes another an exact amount, and pays it in USDC only after confirming it in the chat. Today a
// bill is what a lost loser-pays wager becomes (loser-pays/engine.ts settlementBill): the winner is the payer, paid
// back; the loser is the debtor. A bill never changes once stored; `revision` stays 1, and is kept because the amount
// guard and the executor key every payment by reference and revision.
export interface Bill {
  id: string;
  groupId: string;
  revision: number;
  // The member who is paid.
  payerId: string;
  // The member who owes `amount`. Null only on a row an older build stored for a bill split among several members:
  // its open lines can still be paid and reconciled, but it never opens new ones.
  debtorId: string | null;
  amount: bigint;
  // The message the bill is about (the wager's own line). Bluff posts every line of the bill as a reply to it.
  sourceMessageId: string;
}

// Bluff's record of a member of the group: the display name it says, and the handle (phone number or email) the
// member chats from, which tells apart two members with the same name.
export interface MemberRecord {
  name: string;
  handle: string;
}

// draft: Bluff has posted the bill's readback (the line the payer 👍s to send it). confirmed: the payer confirmed it.
// settling: the debtor's share is open. settled: it is paid.
export type BillStatus = "draft" | "confirmed" | "settling" | "settled";

// Where a bill lives: the chat app and the group on it. A message ID means something only inside one scope (Telegram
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
// elsewhere, and only while this revision is still the bill's current one.
export interface ShareConfirmation {
  memberId: string;
  billId: string;
  revision: number;
  amount: bigint;
}
