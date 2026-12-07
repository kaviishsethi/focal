// Where a take comes from. Every source (a group chat, the web, a post on X) hands focal the same thing:
// the take's raw words and its origin. The read, the basket and the payoff are the same for all of them
// (intake.ts), so a new source is only a new SourceKind and whatever delivers its text.
import type { Basket, Belief, NoOfferReason, OfferText, Payoff } from "../basket/index.ts";

export type SourceKind = "imessage" | "telegram" | "web" | "x";

export interface TakeOrigin {
  source: SourceKind;
  /** The source's own ID for the take: a chat message ID, a post ID. */
  externalId?: string;
  /** A link back to the take, where the source has one. */
  url?: string;
  /** The chat the take was said in. */
  groupId?: string;
  /** Who said it, as the source identifies them (a phone, a Telegram ID, an X handle). */
  authorHandle: string;
  /** Their display name. */
  authorName: string;
  at: number;
}

export interface TakeOffer {
  /** Every belief the basket backs, primary first: one, or a thesis's up to three. */
  beliefs: Belief[];
  basket: Basket;
  text: OfferText;
}

export interface TakeEvaluation {
  origin: TakeOrigin;
  /** The take's words as given. */
  text: string;
  /** What the reader found in them (none for chatter). */
  beliefs: Belief[];
  offer: (TakeOffer & {
    /** The least a call takes. */
    minimumMicros: bigint;
    /** The amount the payoff is at: $20, or the minimum rounded up to whole dollars when that's more. */
    previewMicros: bigint;
    payoff: Payoff;
  }) | null;
  /** Why there's no offer: no take in the words, or the first belief's reason. Null with an offer. */
  reason: NoOfferReason | "no_take" | null;
}
