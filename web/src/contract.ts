// The view-model contract the Bluff server sends the web app. Money is a decimal string.

export type Mode = "live" | "paper";

export interface OfferView {
  offerId: string;
  status: "open" | "called" | "expired";
  quote: string;
  summary: string;
  legs: LegView[];
  totalUsd: string;
  maxLossUsd: string;
  pricesNote: string | null;
  mode: Mode;
  expiresAt: string;
}

export interface LegView {
  id: string;
  kind: "perp" | "event";
  line: string;
  reason: string;
  amountUsd: string;
  event?: {
    question: string;
    outcome: "yes" | "no";
    priceCents: number;
    closes: string;
  };
}

export type ShareStatus = "owes" | "paid" | "payer";

export interface SplitPay {
  recipient: string;
  amountUsd: string;
  reference: string;
  usdcMint: string;
}

export interface SplitView {
  splitId: string;
  title: string;
  totalUsd: string;
  payerName: string;
  you: { shareUsd: string; status: ShareStatus } | null;
  people: { name: string; shareUsd: string; status: ShareStatus }[];
  items: { label: string; amountUsd: string; who: string[] }[] | null;
  pay: SplitPay | null;
}

// A live call returns transactions for the member to sign. That path isn't built yet.
export type CallResult = { mode: "paper"; ok: true } | { mode: "live"; transactions: string[] };
