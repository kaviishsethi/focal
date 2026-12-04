/** One resolved belief, rendered as a shareable receipt that quotes the chat. */
export type ReceiptCardData = {
  /** The member who called it, in the chat's own casing. */
  memberName: string;
  /** The original message, verbatim. */
  quote: string;
  /** Lowercase date label such as "dec 2, 2026". */
  timestampLabel: string;
  status: "open" | "won" | "lost" | "closed" | "all_talk";
  /** The basket that backed the quote. Empty means the card was never called. */
  legs: readonly { label: string; amountLabel: string }[];
  /** Signed P&L readout, e.g. "+$14.20 (+28%)". Null while unresolved. */
  pnlLabel: string | null;
  pnlDirection: "up" | "down" | "flat";
  /** Short receipt hash such as "a3f9c2...81d0". */
  receiptHash: string | null;
  /** Solana transaction signature behind the receipt, when it exists. */
  onChainSignature: string | null;
  /** A paper-mode basket never moved real money. */
  paperMode?: boolean;
};

/** One side of a rivalry: the members who called a take and the ones who faded it. */
export type RivalryCardData = {
  quote: string;
  subject: string;
  callers: readonly { name: string; amountLabel: string; pnlLabel: string }[];
  faders: readonly { name: string; amountLabel: string; pnlLabel: string }[];
  /** Lowercase state label such as "live · faders ahead". */
  statusLabel: string;
  /** Short receipt hash such as "a3f9c2...81d0", stamped or local. */
  receiptHash: string | null;
  /** Solana transaction signature behind the receipt, when it exists. */
  onChainSignature?: string | null;
};

/** A group's board: the members with money down, and the ones with nothing but takes. */
export type BoardCardData = {
  groupLabel: string;
  /** Lowercase date label such as "dec 2, 2026". */
  dateLabel: string;
  topCallers: readonly { rank: number; name: string; pnlLabel: string; hitRateLabel: string }[];
  allTalk: readonly { name: string; takesCount: number; hitRateLabel: string }[];
};

/** A public take as a conviction card (/t/:id): the quote, its basket, what a preview amount does, the stub. */
export type TakeCardData = {
  quote: string;
  authorName: string;
  source: "imessage" | "telegram" | "web" | "x";
  /** Each leg in words, "long nvda". Empty: no basket. */
  legs: readonly string[];
  /** "min $5.15", or null without a basket. */
  minCallLabel: string | null;
  /** "$20": the amount the scenarios are at. */
  previewLabel: string | null;
  scenarios: readonly { label: "wrong" | "flat" | "right"; pnlLabel: string }[];
  /** Why there's no basket, as the card says it. */
  noOfferLine: string | null;
  callersCount: number;
  fadersCount: number;
  receiptHash: string | null;
  onChainSignature: string | null;
};
