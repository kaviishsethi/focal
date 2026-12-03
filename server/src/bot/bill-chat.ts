// Bills in the group chat, behind the loop's BillHandler seam. A bill is stored, and its readback posted and bound,
// elsewhere (the tracker, when a loser-pays wager settles). From there:
//   1. The payer's 👍 on that readback, or their threaded "yes" or "right", confirms it (confirmReadback). Then the
//      debtor's share opens (openShares) and their line is posted as a reply to the bill's source and bound
//      (postShareLine); a debtor without a wallet Bluff can move gets the Solana Pay link on its own right after it.
//   2. The debtor's 👍 on their own line, or their "pay" (threaded, or alone with exactly one open line of theirs posted
//      before it), confirms it and claims its payment (confirmShare). Only then does the executor pay it, and its
//      outcome is recorded (settlePayment). Each event is decided once.
// Every target and lookup is scoped by chat app and group, since Telegram numbers messages per chat.
// Only a member's own typed words confirm: a forward, or text with media, is chatter.
// Logs carry ids, never message text.
import { confirms, readbackWords, requestText } from "../bills/index.ts";
import type { BillStorage, ChatReaction, ChatScope, PaymentOutcome, ShareClaim, StoredBill, StoredRequest } from "../bills/index.ts";
import { isThumbsUp } from "./commands.ts";
import type { BillContext, BillHandler } from "./bills.ts";
import type { ExecutorOutcome } from "./executor.ts";
import { sentAfter } from "./transport.ts";
import type { InboundMessage, InboundReaction } from "./transport.ts";
import { outcomeLine } from "./voice.ts";

export interface BillChatDeps {
  bills: BillStorage;
  logger: Pick<Console, "warn">;
}

/** "pay", case, surrounding space and a trailing "." or "!" aside: what confirms a member's own line. */
function isPay(text: string): boolean {
  return text.normalize("NFKC").trim().toLowerCase().replace(/[.!]+$/, "") === "pay";
}

// A "pay" threaded to a bill's readback or source instead of the member's own line.
const payOnLineText = "reply pay or 👍 on your share line above.";

/** Only an executor that proved nothing moved frees the share to be confirmed again. */
function paymentOutcome(outcome: ExecutorOutcome): PaymentOutcome {
  switch (outcome.kind) {
    case "done": return "paid";
    case "failed":
    case "insufficient_funds":
    case "below_minimum": return "failed";
    default: return "ambiguous";
  }
}

export function createBillHandler({ bills, logger }: BillChatDeps): BillHandler {
  const scopeOf = (context: BillContext): ChatScope => ({ app: context.app, groupId: context.event.groupId });

  /**
   * The one line a bare "pay" is for: the member's only open line posted before the message, by the
   * chat's own order. Undefined when there isn't exactly one, or when any line's order can't be told.
   */
  function bareTarget(context: BillContext, event: InboundMessage): StoredRequest | undefined {
    const before: StoredRequest[] = [];
    for (const line of bills.openLines(scopeOf(context), event.handle)) {
      if (line.messageId === null || line.postedAt === null) return undefined;
      const after = sentAfter(context.app, { messageId: line.messageId, postedAt: line.postedAt }, event);
      if (after === undefined) return undefined;
      if (after) before.push(line);
    }
    return before.length === 1 ? before[0] : undefined;
  }

  /**
   * True when `replyTo` is a bill's readback or source and the member has an open line on that bill: a "pay" there
   * moves nothing, but is told where it goes.
   */
  function misplacedPay(context: BillContext, memberId: string, replyTo: string): boolean {
    const scope = scopeOf(context);
    const readback = bills.readbackBill(scope, replyTo)?.bill.id;
    return bills.openLines(scope, memberId).some((line) =>
      line.billId === readback || bills.get(line.billId)?.bill.sourceMessageId === replyTo);
  }

  const recordsOf = (context: BillContext) =>
    new Map(context.members.map(({ handle, name }) => [handle, { name, handle }]));

  /** The payer confirmed: open the debtor's share and post their line. */
  async function openShares(context: BillContext, { bill }: StoredBill): Promise<void> {
    if (bill.debtorId === null) return;
    const wallets = new Map<string, string | null>();
    for (const memberId of new Set([bill.payerId, bill.debtorId])) {
      const wallet = context.wallets.get(memberId);
      // The payer is paid at their address. Bluff moves the debtor's share only with its signer on and not paused.
      const usable = memberId === bill.payerId || (wallet?.signer === "active" && !wallet.paused);
      wallets.set(memberId, wallet && usable ? wallet.address : null);
    }
    const requests = bills.openShares(bill.id, bill.revision, wallets, Date.now());
    const records = recordsOf(context);
    for (const request of requests) {
      const posted = await context.reply(bill.sourceMessageId, requestText(bill, records, request));
      if (request.inChat) bills.postShareLine(request.reference, posted, Date.now());
      else await context.post(request.url);
    }
  }

  /** The member confirmed their own line and its payment is claimed: pay it, record how it went, and say so. */
  async function pay(context: BillContext, { request, confirmationId, resumed }: ShareClaim, eyesOn: string): Promise<void> {
    const source = bills.get(request.billId)?.bill.sourceMessageId;
    if (source === undefined) throw new Error("A claimed share has no bill");
    const outcome = await context.payShare({
      reference: request.reference, revision: request.revision, amountMicros: request.amount, confirmationId, resumed,
    });
    bills.settlePayment(request.reference, confirmationId, paymentOutcome(outcome), Date.now());
    if (outcome.kind !== "done") {
      await context.reply(source, outcomeLine(outcome, request.amount)!);
      return;
    }
    await context.react(eyesOn, "👀");
    if (context.label) await context.reply(source, context.label);
  }

  /**
   * A 👍 or threaded word on one of Bluff's bill messages, or a bare "pay" (`said` null when its line
   * couldn't be told). True when it confirmed something.
   */
  async function confirmation(context: BillContext, said: ChatReaction | null, eyesOn: string): Promise<boolean> {
    const scope = scopeOf(context);
    const now = Date.now();
    if (said !== null) {
      // A payer with no wallet can't be paid: the readback stays unconfirmed until they set one up.
      const on = said.kind === "tapback" ? said.messageId : said.replyTo;
      const pending = bills.readbackBill(scope, on);
      if (pending?.status === "draft" && pending.bill.debtorId !== null && !context.wallets.has(pending.bill.payerId)
        && confirms(said, { messageId: on, memberId: pending.bill.payerId }, readbackWords)) {
        await context.setup(eyesOn);
        return true;
      }
      const readback = bills.confirmReadback(scope, said, now);
      if (readback) {
        await openShares(context, readback);
        return true;
      }
      // Confirmed, but its share never opened (a step failed in between): the payer's 👍 again opens it.
      // openShares is compare-and-set on confirmed, so it opens once.
      const stranded = bills.readbackBill(scope, on);
      if (stranded?.status === "confirmed" && stranded.bill.debtorId !== null
        && confirms(said, { messageId: on, memberId: stranded.bill.payerId }, readbackWords)) {
        await openShares(context, stranded);
        return true;
      }
    }
    const claim = bills.confirmShare(scope, context.event.eventId, said, now, (request) =>
      context.recordShare({ reference: request.reference, revision: request.revision, amountMicros: request.amount }));
    if (!claim) return false;
    await pay(context, claim, eyesOn);
    return true;
  }

  async function reaction(context: BillContext, event: InboundReaction): Promise<boolean> {
    if (!event.added) return false;
    const said: ChatReaction = {
      kind: "tapback", memberId: event.handle, messageId: event.messageId,
      reaction: isThumbsUp(event.emoji) ? "like" : "custom", emoji: event.emoji,
    };
    return confirmation(context, said, event.messageId);
  }

  async function message(context: BillContext, event: InboundMessage): Promise<boolean> {
    // Only the member's own typed words confirm. A forward or a caption is chatter.
    if (!event.original) return false;
    if (event.replyTo !== undefined) {
      const said: ChatReaction = { kind: "reply", memberId: event.handle, replyTo: event.replyTo, text: event.text };
      if (await confirmation(context, said, event.messageId)) return true;
      if (isPay(event.text) && misplacedPay(context, event.handle, event.replyTo)) {
        await context.reply(event.messageId, payOnLineText);
        return true;
      }
      return false;
    }
    if (!isPay(event.text)) return false;
    const line = bareTarget(context, event);
    const said: ChatReaction | null = line?.messageId
      ? { kind: "reply", memberId: event.handle, replyTo: line.messageId, text: event.text }
      : null;
    return confirmation(context, said, event.messageId);
  }

  return {
    async handle(context) {
      const { event } = context;
      try {
        return event.kind === "reaction" ? await reaction(context, event) : await message(context, event);
      } catch {
        logger.warn("bill step failed", { groupId: event.groupId });
        return false;
      }
    },
  };
}
