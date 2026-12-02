// The seam for the bill-split chat flow, which comes in the next package. The loop hands it every
// inbound group message and reaction first.
import type { MemberWallet } from "../wallets/storage.ts";
import type { ExecutorOutcome } from "./executor.ts";
import type { InboundMessage, InboundReaction } from "./transport.ts";

export interface GroupMember {
  handle: string;
  /** From Bluff's member record, never from the model. */
  name: string;
}

export interface SplitContext {
  event: InboundMessage | InboundReaction;
  members: readonly GroupMember[];
  /** Each member's wallet record, looked up before any transaction. Missing means no wallet yet. */
  wallets: ReadonlyMap<string, MemberWallet>;
  /** Posts a reply to a message, paced like every other line, and resolves to the posted ID. */
  reply(messageId: string, text: string): Promise<string>;
  /**
   * Records the sender's own confirmation of a share (this event is the confirmation) and pays it
   * through the executor. There is no handle argument: a member can only confirm their own share.
   */
  confirmShare(share: { reference: string; revision: number; amountMicros: bigint }): Promise<ExecutorOutcome>;
}

export interface SplitHandler {
  /** True when the event was part of a split, so the loop does nothing more with it. */
  handle(context: SplitContext): Promise<boolean>;
}

export const noSplits: SplitHandler = { handle: async () => false };
