// Bills in the group chat, end to end, behind the loop's SplitHandler seam. Order of a split:
//   1. A message the prefilter lets through is read by the model (readSplitIntent, readReceipt) and
//      checked by the engine. A start or change is stored, then Bluff asks who's missing, or posts the
//      readback as a reply to the split's source message and binds it (postReadback).
//   2. The payer's 👍 on that readback, or their threaded "yes" or "right", confirms it
//      (confirmReadback). Then the shares open (openShares) and each member's line is posted as a
//      reply to the source and bound (postShareLine); a member without a wallet Bluff can move gets
//      the Solana Pay link on its own right after their line.
//   3. A member's 👍 on their own line, or their "pay" (threaded, or alone with exactly one open line
//      of theirs posted before it), confirms it and claims its payment (confirmShare). Only then does
//      the executor pay it, and its outcome is recorded (settlePayment). Each event is decided once.
// Every target and lookup is scoped by chat app and group, since Telegram numbers messages per chat.
// Only a member's own typed words confirm: a forward, or text with media, is chatter.
// Every line comes from the engine's text.ts, or the loop's voice for the executor's outcome. Logs
// carry ids, never message text.
import { randomUUID } from "node:crypto";
import type { ChatWindow } from "../reader/types.ts";
import {
  allocate, askText, confirms, otherPayerText, readbackText, readbackWords, readReceipt, readSplitIntent,
  receiptTotalText, requestText, splitClosedText, splitConfig, StaleSplit, startSplit, tipKeptText, TwoAmounts,
  unreadableText, unresolved, whichAmountText, whichItemText,
} from "../split/index.ts";
import type {
  ChatReaction, ChatScope, IntentReading, IntentRefusal, MemberRecord, PaymentOutcome, PostedReceipt, ReceiptImage,
  ReceiptReading, ReceiptRejection, ShareClaim, Split, SplitIntent, SplitStorage, StoredRequest, StoredSplit,
} from "../split/index.ts";
import type { SplitClient } from "../split/model.ts";
import { nameKey, whichMemberText } from "../split/text.ts";
import { isThumbsUp, parseCall, parseCallMe } from "./commands.ts";
import { botConfig } from "./config.ts";
import { heicToJpeg, heicTypes } from "./heic.ts";
import type { GroupMember, SplitContext, SplitHandler } from "./splits.ts";
import type { BotStorage } from "./storage.ts";
import type { ExecutorOutcome } from "./executor.ts";
import { sentAfter } from "./transport.ts";
import type { InboundMessage, InboundReaction } from "./transport.ts";
import { outcomeLine } from "./voice.ts";

/** The model reads. Without them (no OPENAI_API_KEY) nothing new is read; confirmations still work. */
export interface SplitReads {
  intent(window: ChatWindow, split: Split | undefined, names: ReadonlyMap<string, string>): Promise<IntentReading>;
  receipt(image: ReceiptImage): Promise<ReceiptReading>;
}

export function splitReads(client: SplitClient): SplitReads {
  return {
    intent: (window, split, names) => readSplitIntent(window, split, names, { client }),
    receipt: (image) => readReceipt(image, { client }),
  };
}

export interface SplitChatDeps {
  splits: SplitStorage;
  messages: Pick<BotStorage, "window" | "speakers">;
  reads?: SplitReads;
  /** HEIC or HEIF photo to JPEG. Defaults to macOS's sips (heic.ts); throws when it can't. */
  convert?: (data: Uint8Array) => Promise<Uint8Array>;
  logger: Pick<Console, "warn">;
}

const sipsConvert = (data: Uint8Array) =>
  heicToJpeg(data, { maxBytes: botConfig.receipt.maxBytes, timeoutMs: botConfig.receipt.convertTimeoutMs });

// The prefilter. Commands and confirmations are never read. A start needs one of these words in its own message (the
// engine refuses one without), so with no open split nothing else is read. While a split is open, a number or "$"
// (an amount, a tip, a correction), a tip word, "it was just us", a claim verb with a word of an item on it, or a
// member's name with a word that adds or drops someone also reach the model.
const startWords = /\b(?:split|splitting|owe|owes|owed|venmo me|pay me|send it to me|send me)\b/;
const tipWords = /\b(?:tip|tips|tipped|tipping|gratuity)\b/;
const closeWords = /\b(?:just us|only us|that's everyone|thats everyone|that's all of us|nobody else|no one else)\b/;
const memberWords = /\b(?:there|too|also|came|joined|in|add|with|out|left|remove|drop|skip|minus|without|not|no|never|wasn't|wasnt|isn't|didn't|didnt)\b/;
const claimVerbs = new Set(["had", "have", "has", "got", "get", "ate", "eat", "ordered", "order", "drank", "drink", "shared",
  "share", "took", "mine"]);
const receiptTypes = new Set<string>(["image/png", "image/jpeg", "image/webp"]);

function plain(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
}

function letterWords(text: string): string[] {
  return plain(text).split(/[^\p{L}']+/u).filter(Boolean).map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word));
}

/** True when a message could be a bill, a claim, a tip or a correction, so it's worth a model read. */
export function mightBeSplit(text: string, open: Split | undefined, members: readonly GroupMember[]): boolean {
  if (parseCall(text) || parseCallMe(text)) return false;
  const said = plain(text);
  if (startWords.test(said)) return true;
  if (!open) return false;
  if (/[\d$]/.test(said) || tipWords.test(said) || closeWords.test(said)) return true;
  const words = new Set(letterWords(said));
  const itemWords = new Set(open.items.flatMap((item) => letterWords(item.label).filter((word) => word.length >= 3)));
  if ([...words].some((word) => claimVerbs.has(word)) && [...words].some((word) => itemWords.has(word))) return true;
  const padded = ` ${nameKey(said)} `;
  return memberWords.test(said) && members.some(({ name }) => nameKey(name) !== "" && padded.includes(` ${nameKey(name)} `));
}

// A "which chris?" waits this long for its answer: "1111", "chris …2222", "the first one", from the bill's author or as
// a reply to the question. The answer resumes the bill; anything else is read as it would be.
const clarifyMs = 10 * 60_000;
const ordinals: readonly (readonly string[])[] = [["first", "1st"], ["second", "2nd"], ["third", "3rd"], ["fourth", "4th"]];
const answerFiller = new Set(["the", "one", "it's", "its", "it", "is", "i", "mean"]);

/** A "which <name>?" Bluff asked: the bill it's about and the members it named, in the order it said them. */
interface Clarifying {
  questionId: string;
  original: InboundMessage;
  candidates: readonly string[];
  at: number;
}

/**
 * The one candidate an answer to "which <name>?" picks: an ordinal ("first", "the second one"), or the end of a handle
 * ("1111", "…1111", "chris 1111"), with the shared name and filler aside. Undefined unless that's all it says.
 */
export function chosenMember(text: string, candidates: readonly string[], names: ReadonlyMap<string, string>): string | undefined {
  const nameWords = new Set(candidates.flatMap((handle) => nameKey(names.get(handle) ?? "").split(" ")));
  const rest = plain(text).split(/[^\p{L}\p{N}']+/u).filter((word) => word && !nameWords.has(word) && !answerFiller.has(word));
  if (rest.length !== 1) return undefined;
  const [said] = rest as [string];
  const place = said === "last" ? candidates.length - 1 : ordinals.findIndex((words) => words.includes(said));
  if (place >= 0) return candidates[place];
  if (!/^[\p{L}\p{N}]{3,}$/u.test(said)) return undefined;
  const matches = candidates.filter((handle) => {
    const digits = handle.replace(/\D/g, "");
    const local = handle.toLowerCase().split("@")[0]?.replace(/[^a-z0-9]/g, "") ?? "";
    return (/^\d+$/.test(said) && digits.endsWith(said)) || local.endsWith(said);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

/** "pay", case, surrounding space and a trailing "." or "!" aside: what confirms a member's own line. */
function isPay(text: string): boolean {
  return text.normalize("NFKC").trim().toLowerCase().replace(/[.!]+$/, "") === "pay";
}

// A "pay" threaded to a split's readback or bill instead of the member's own line.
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

// Receipts that are plainly receipts but don't add up get the engine's question; a photo that may be no receipt at all
// gets it only when its message asks for a split. A foreign or oversized bill gets no line from the engine.
const notAddingUp = new Set<ReceiptRejection>(["no_items", "no_total", "bad_amount", "items_off_subtotal", "parts_off_total"]);

function refusalLine(refusal: IntentRefusal, records: ReadonlyMap<string, MemberRecord>): string | undefined {
  switch (refusal.rejection) {
    case "other_payer": return otherPayerText(refusal.paidBy, records);
    case "ambiguous_amount": return whichAmountText();
    case "ambiguous_item": return whichItemText();
    case "receipt_total": return receiptTotalText();
    case "ambiguous_member": return whichMemberText(refusal.memberIds, records);
    default: return undefined;
  }
}

export function createSplitHandler({ splits, messages, reads, convert = sipsConvert, logger }: SplitChatDeps): SplitHandler {
  // The newest readable receipt per group, waiting for the message that asks to split it.
  const receipts = new Map<string, { posted: PostedReceipt; at: number }>();
  // The open "which <name>?" per chat app and group, waiting for its answer.
  const clarifying = new Map<string, Clarifying>();
  const clarifyKey = (context: SplitContext) => `${context.app}\u0000${context.event.groupId}`;

  const scopeOf = (context: SplitContext): ChatScope => ({ app: context.app, groupId: context.event.groupId });

  /**
   * The one line a bare "pay" is for: the member's only open line posted before the message, by the
   * chat's own order. Undefined when there isn't exactly one, or when any line's order can't be told.
   */
  function bareTarget(context: SplitContext, event: InboundMessage): StoredRequest | undefined {
    const before: StoredRequest[] = [];
    for (const line of splits.openLines(scopeOf(context), event.handle)) {
      if (line.messageId === null || line.postedAt === null) return undefined;
      const after = sentAfter(context.app, { messageId: line.messageId, postedAt: line.postedAt }, event);
      if (after === undefined) return undefined;
      if (after) before.push(line);
    }
    return before.length === 1 ? before[0] : undefined;
  }

  /**
   * True when `replyTo` is a split's readback or bill and the member has an open line on that split: a "pay" there
   * moves nothing, but is told where it goes.
   */
  function misplacedPay(context: SplitContext, memberId: string, replyTo: string): boolean {
    const scope = scopeOf(context);
    const readback = splits.readbackSplit(scope, replyTo)?.split.id;
    return splits.openLines(scope, memberId).some((line) =>
      line.splitId === readback || splits.get(line.splitId)?.split.sourceMessageId === replyTo);
  }

  const recordsOf = (context: SplitContext) =>
    new Map(context.members.map(({ handle, name }) => [handle, { name, handle }]));

  /** Asks who's missing, or posts and binds the readback of this revision. */
  async function draft(context: SplitContext, split: Split): Promise<void> {
    if (unresolved(split, allocate(split))) {
      const ask = askText(split);
      if (ask) await context.reply(split.sourceMessageId, ask);
      return;
    }
    const posted = await context.reply(split.sourceMessageId, readbackText(split, recordsOf(context)));
    try {
      splits.postReadback(split.id, split.revision, posted, Date.now());
    } catch (error) {
      // A newer revision came in while this one was posting; its own readback follows.
      if (!(error instanceof StaleSplit)) throw error;
    }
  }

  /** The payer confirmed: open the shares and post each member's line. */
  async function openShares(context: SplitContext, { split }: { split: Split }): Promise<void> {
    // The payer is looked up too, as the one paid, even when not a member of the split (a lost wager's 1-to-1 bill).
    const wallets = new Map<string, string | null>();
    for (const memberId of new Set([split.payerId, ...split.memberIds])) {
      const wallet = context.wallets.get(memberId);
      // The payer is paid at their address. Bluff moves a member's share only with its signer on and not paused.
      const usable = memberId === split.payerId || (wallet?.signer === "active" && !wallet.paused);
      wallets.set(memberId, wallet && usable ? wallet.address : null);
    }
    const requests = splits.openShares(split.id, split.revision, wallets, Date.now());
    const records = recordsOf(context);
    for (const request of requests) {
      const posted = await context.reply(split.sourceMessageId, requestText(split, records, request));
      if (request.inChat) splits.postShareLine(request.reference, posted, Date.now());
      else await context.post(request.url);
    }
  }

  /** The member confirmed their own line and its payment is claimed: pay it, record how it went, and say so. */
  async function pay(context: SplitContext, { request, confirmationId, resumed }: ShareClaim, eyesOn: string): Promise<void> {
    const source = splits.get(request.splitId)?.split.sourceMessageId;
    if (source === undefined) throw new Error("A claimed share has no split");
    const outcome = await context.payShare({
      reference: request.reference, revision: request.revision, amountMicros: request.amount, confirmationId, resumed,
    });
    splits.settlePayment(request.reference, confirmationId, paymentOutcome(outcome), Date.now());
    if (outcome.kind !== "done") {
      await context.reply(source, outcomeLine(outcome, request.amount)!);
      return;
    }
    await context.react(eyesOn, "👀");
    if (context.label) await context.reply(source, context.label);
  }

  /**
   * A 👍 or threaded word on one of Bluff's split messages, or a bare "pay" (`said` null when its line
   * couldn't be told). True when it confirmed something.
   */
  async function confirmation(context: SplitContext, said: ChatReaction | null, eyesOn: string): Promise<boolean> {
    const scope = scopeOf(context);
    const now = Date.now();
    if (said !== null) {
      // A payer with no wallet can't be paid back: the readback stays unconfirmed until they set one up.
      const on = said.kind === "tapback" ? said.messageId : said.replyTo;
      const pending = splits.readbackSplit(scope, on);
      if (pending?.status === "draft" && !context.wallets.has(pending.split.payerId)
        && confirms(said, { messageId: on, memberId: pending.split.payerId }, readbackWords)) {
        await context.setup(eyesOn);
        return true;
      }
      const readback = splits.confirmReadback(scope, said, now);
      if (readback) {
        await openShares(context, readback);
        return true;
      }
      // Confirmed, but its shares never opened (a step failed in between): the payer's 👍 again opens them.
      // openShares is compare-and-set on confirmed, so they open once.
      const stranded = splits.readbackSplit(scope, on);
      if (stranded?.status === "confirmed"
        && confirms(said, { messageId: on, memberId: stranded.split.payerId }, readbackWords)) {
        await openShares(context, stranded);
        return true;
      }
    }
    const claim = splits.confirmShare(scope, context.event.eventId, said, now, (request) =>
      context.recordShare({ reference: request.reference, revision: request.revision, amountMicros: request.amount }));
    if (!claim) return false;
    await pay(context, claim, eyesOn);
    return true;
  }

  async function reaction(context: SplitContext, event: InboundReaction): Promise<boolean> {
    if (!event.added) return false;
    const said: ChatReaction = {
      kind: "tapback", memberId: event.handle, messageId: event.messageId,
      reaction: isThumbsUp(event.emoji) ? "like" : "custom", emoji: event.emoji,
    };
    return confirmation(context, said, event.messageId);
  }

  const namesOf = (context: SplitContext) => new Map(context.members.map(({ handle, name }) => [handle, name]));

  /** The window the model reads: stored messages up to this one, named from `names` (Bluff's member record). */
  function windowFor(names: ReadonlyMap<string, string>, event: InboundMessage): ChatWindow {
    const stored = messages.window(event.groupId, event.at).messages;
    const newest = stored.find((message) => message.messageId === event.messageId);
    const ordered = newest ? [...stored.filter((message) => message !== newest), newest] : stored;
    return {
      groupId: event.groupId,
      messages: ordered.map((message) => ({ ...message, memberName: names.get(message.memberId) ?? message.memberName })),
    };
  }

  /** Members of the group, by their record's handle, who sent their own words in it lately, up to this message. */
  function speakersFor(context: SplitContext, event: InboundMessage): string[] {
    const handles = new Set(context.members.map(({ handle }) => handle));
    return messages.speakers(event.groupId, event.at - splitConfig.recentSpeakersMs, event.at).filter((handle) => handles.has(handle));
  }

  /** A receipt photo: read, then held for the message asking to split it. True when Bluff answered it. */
  async function receipt(context: SplitContext, event: InboundMessage, read: SplitReads, asks: boolean): Promise<boolean> {
    const media = event.media.find((item) => receiptTypes.has(item.mimeType) || heicTypes.has(item.mimeType));
    if (!media) return false;
    let data: Uint8Array;
    try {
      data = await context.download(media);
    } catch {
      logger.warn("receipt download failed", { groupId: event.groupId });
      return false;
    }
    let mimeType = media.mimeType as ReceiptImage["mimeType"];
    if (heicTypes.has(media.mimeType)) {
      try {
        data = await convert(data);
        mimeType = "image/jpeg";
      } catch {
        logger.warn("receipt conversion failed", { groupId: event.groupId });
        return false;
      }
    }
    const reading = await read.receipt({ data, mimeType });
    if ("rejection" in reading) {
      const answer = notAddingUp.has(reading.rejection) || (reading.rejection === "unreadable" && asks);
      if (answer) await context.reply(event.messageId, unreadableText());
      return answer;
    }
    receipts.set(event.groupId, { posted: { receipt: reading.receipt, messageId: event.messageId, memberId: event.handle }, at: event.at });
    return false;
  }

  async function start(context: SplitContext, event: InboundMessage, intent: Extract<SplitIntent, { kind: "start" }>): Promise<boolean> {
    const held = receipts.get(event.groupId);
    const posted = held && event.at - held.at <= splitConfig.followUpMs ? held.posted : undefined;
    let split: Split | undefined;
    try {
      split = startSplit(intent, { id: randomUUID(), groupId: event.groupId, receipt: posted, speakers: speakersFor(context, event) });
    } catch (error) {
      if (!(error instanceof TwoAmounts)) throw error;
      await context.reply(event.messageId, whichAmountText());
      return true;
    }
    if (!split) return false;
    if (posted) receipts.delete(event.groupId);
    if (clarifying.get(clarifyKey(context))?.original.handle === event.handle) clarifying.delete(clarifyKey(context));
    splits.create(split, context.app, Date.now());
    await draft(context, split);
    return true;
  }

  async function change(
    context: SplitContext, event: InboundMessage, open: StoredSplit | undefined,
    intent: Exclude<SplitIntent, { kind: "none" | "start" }>,
  ): Promise<boolean> {
    if (!open) return false;
    const result = splits.apply(open.split.id, intent, Date.now());
    if ("rejection" in result) {
      if (result.rejection !== "split_closed") return false;
      await context.reply(event.messageId, splitClosedText());
      return true;
    }
    if (!result.changed) return true;
    const kept = intent.kind === "correction" && intent.total !== null ? tipKeptText(result.split) : undefined;
    if (kept) await context.reply(result.split.sourceMessageId, kept);
    await draft(context, result.split);
    return true;
  }

  async function message(context: SplitContext, event: InboundMessage): Promise<boolean> {
    // Only the member's own typed words confirm. A forward or a caption is chatter, and still reaches the reader.
    if (event.original && event.replyTo !== undefined) {
      const said: ChatReaction = { kind: "reply", memberId: event.handle, replyTo: event.replyTo, text: event.text };
      if (await confirmation(context, said, event.messageId)) return true;
      if (isPay(event.text) && misplacedPay(context, event.handle, event.replyTo)) {
        await context.reply(event.messageId, payOnLineText);
        return true;
      }
    } else if (event.original && isPay(event.text)) {
      const line = bareTarget(context, event);
      const said: ChatReaction | null = line?.messageId
        ? { kind: "reply", memberId: event.handle, replyTo: line.messageId, text: event.text }
        : null;
      return confirmation(context, said, event.messageId);
    }

    if (!context.fresh || !reads) return false;
    const asks = startWords.test(plain(event.text));
    if (event.media.length && await receipt(context, event, reads, asks)) return true;
    if (await answered(context, event, reads)) return true;
    const open = splits.openSplit(scopeOf(context), Date.now() - botConfig.retentionMs);
    if (!mightBeSplit(event.text, open?.split, context.members)) return false;
    return act(context, event, reads, open, namesOf(context));
  }

  /** Reads `event` as the newest message of `window`, its members named from `names`, and starts, changes or asks. */
  async function act(
    context: SplitContext, event: InboundMessage, read: SplitReads, open: StoredSplit | undefined, names: ReadonlyMap<string, string>,
    window = windowFor(names, event),
  ): Promise<boolean> {
    const reading = await read.intent(window, open?.split, names);
    if ("rejection" in reading) {
      const records = recordsOf(context);
      const line = refusalLine(reading, records);
      if (!line) return false;
      const questionId = await context.reply(event.messageId, line);
      if (reading.rejection === "ambiguous_member") {
        const candidates = reading.memberIds.filter((memberId) => records.has(memberId));
        if (candidates.length >= 2) clarifying.set(clarifyKey(context), { questionId, original: event, candidates, at: Date.now() });
      }
      return true;
    }
    const { intent } = reading;
    if (intent.kind === "none") return false;
    if (intent.kind === "start") return start(context, event, intent);
    return change(context, event, open, intent);
  }

  /**
   * An answer to the group's open "which <name>?", from the bill's author or as a reply to the question: the bill is
   * read again with the members it didn't pick named as Bluff says them ("chris 2222"), so its name means the one picked.
   */
  async function answered(context: SplitContext, event: InboundMessage, read: SplitReads): Promise<boolean> {
    const key = clarifyKey(context);
    const asked = clarifying.get(key);
    if (!asked) return false;
    if (Date.now() - asked.at > clarifyMs) {
      clarifying.delete(key);
      return false;
    }
    if (event.handle !== asked.original.handle && event.replyTo !== asked.questionId) return false;
    const names = namesOf(context);
    const picked = chosenMember(event.text, asked.candidates, names);
    if (picked === undefined) return false;
    clarifying.delete(key);
    for (const other of asked.candidates) {
      if (other === picked) continue;
      const digits = other.replace(/\D/g, "");
      const tail = (digits.length >= 4 ? digits : other.split("@")[0]?.replace(/[^a-z0-9]/gi, "") ?? "").slice(-4);
      names.set(other, `${names.get(other) ?? ""} ${tail}`.trim());
    }
    // The bill has to be the newest message of its window, or another one would be read in its place.
    const window = windowFor(names, asked.original);
    if (window.messages.at(-1)?.messageId !== asked.original.messageId) return false;
    const open = splits.openSplit(scopeOf(context), Date.now() - botConfig.retentionMs);
    return act(context, asked.original, read, open, names, window);
  }

  return {
    async handle(context) {
      const { event } = context;
      try {
        return event.kind === "reaction" ? await reaction(context, event) : await message(context, event);
      } catch {
        logger.warn("split step failed", { groupId: event.groupId });
        return false;
      }
    },
  };
}
