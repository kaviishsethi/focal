// The seam for the bill-split chat flow (split-chat.ts). The loop hands it every inbound group message
// and reaction first.
import type { ChatApp } from "../wallets/identities.ts";
import type { MemberWallet } from "../wallets/storage.ts";
import type { ExecutorOutcome } from "./executor.ts";
import type { InboundMedia, InboundMessage, InboundReaction } from "./transport.ts";

export interface GroupMember {
  handle: string;
  /** From Bluff's member record, never from the model. */
  name: string;
}

export interface SplitContext {
  /** The chat app the event came from. With the event's group, the scope of every split target. */
  app: ChatApp;
  event: InboundMessage | InboundReaction;
  /**
   * The message's first delivery, sent within the read window. A text message is stored once, so a
   * redelivered one isn't fresh; a photo with no text isn't stored, and is fresh while it's recent.
   * Always false for a reaction. Only a fresh message is read by the model.
   */
  fresh: boolean;
  members: readonly GroupMember[];
  /** Each member's wallet record, looked up before any transaction. Missing means no wallet yet. */
  wallets: ReadonlyMap<string, MemberWallet>;
  /** The executor's label, said after every share it pays (paper mode's "no real money moves"). */
  label?: string;
  /** Posts a reply to a message, paced like every other line, and resolves to the posted ID. */
  reply(messageId: string, text: string): Promise<string>;
  /** Posts a line on its own, not as a reply, and resolves to the posted ID. */
  post(text: string): Promise<string>;
  /** Best effort. */
  react(messageId: string, emoji: string): Promise<void>;
  /** The setup line and link, as a reply, for a member who needs a wallet first. Best effort. */
  setup(messageId: string): Promise<void>;
  /** A photo from this message, within the receipt size cap and timeout. Throws without saying why. */
  download(media: InboundMedia): Promise<Uint8Array>;
  /**
   * Records the sender's own confirmation of a share in the amount guard, under this event, and
   * returns its id; undefined when the sender's chat identity has no member. Synchronous, on the same
   * connection as the split engine, so it joins the engine's claim transaction. There is no handle
   * argument: a member can only confirm their own share.
   */
  recordShare(share: { reference: string; revision: number; amountMicros: bigint }): number | undefined;
  /**
   * Pays the sender's claimed share through the executor, under its recorded confirmation. `resumed`
   * when finishing a payment a stop interrupted: the executor reconciles before acting.
   */
  payShare(share: {
    reference: string; revision: number; amountMicros: bigint; confirmationId: number; resumed: boolean;
  }): Promise<ExecutorOutcome>;
}

export interface SplitHandler {
  /** True when the event was part of a split, so the loop does nothing more with it. */
  handle(context: SplitContext): Promise<boolean>;
}

export const noSplits: SplitHandler = { handle: async () => false };
