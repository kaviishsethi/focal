// Fixture views for the mock API: one per state the web app has to handle.
import type { OfferView, SplitView } from "../src/contract.ts";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

// Random ed25519 public keys made for these fixtures. Nobody holds them.
export const ADDRESSES = {
  member: "BG1Ch1rkDv6473VC31HRJFg7zzfAGvsMGvMnHnAXJK1b",
  sam: "9H71btLSR6hAHKCvv9mt7iD1NDbTZHYF6HsWvkSYWtzo",
  jo: "Et3BZNGNJKMbqQbkkf7YgYmtW8DtZwRZSqqiQHPisWFQ",
  thaiReference: "4ttoAm54pccsEAgMt8ggURx4MYemHGP5pA2NFmAH1FCG",
  tacosReference: "4MsBcjuxE6vTTKoBTabnW6dgaWmvdw9qxVHi5Yvk5Ebi",
} as const;

/** The mock wallet starts with this much USDC: enough for some fixtures, short for others. */
export const MOCK_BALANCE_USD = "20.00";

export const offers: OfferView[] = [
  {
    // docs/CHARACTER.md §8, the demo's spine. Perp only, on paper.
    offerId: "demo",
    status: "open",
    quote: "lol jensen's cooking again, i'm not selling",
    summary: "bullish NVDA · a few weeks · medium",
    legs: [{ id: "nvda-perp", kind: "perp", line: "long NVDA perp · $5", reason: "gains if nvda goes up", amountUsd: "5.00" }],
    totalUsd: "5.00",
    maxLossUsd: "5.00",
    pricesNote: "test prices from dec 2",
    mode: "paper",
    expiresAt: "2026-12-03T02:00:00.000Z",
  },
  {
    offerId: "nvda",
    status: "open",
    quote: "nvda's hitting 176 before new year, calling it now",
    summary: "bullish NVDA · a few weeks · high",
    legs: [
      { id: "nvda-perp", kind: "perp", line: "long NVDA perp · $4.92", reason: "gains if nvda goes up", amountUsd: "4.92" },
      {
        id: "nvda-176",
        kind: "event",
        line: "yes · NVDA hits $176 by dec 31 · $5",
        reason: "pays out if nvda gets to $176",
        amountUsd: "5.00",
        event: {
          question: "Will NVIDIA (NVDA) close at or above $176 on December 31, 2026?",
          outcome: "yes",
          priceCents: 38,
          closes: "2026-12-31T21:00:00.000Z",
        },
      },
    ],
    totalUsd: "9.92",
    maxLossUsd: "9.92",
    pricesNote: null,
    mode: "live",
    expiresAt: "2026-12-03T02:00:00.000Z",
  },
  {
    offerId: "fed-no",
    status: "open",
    quote: "there's zero chance powell cuts in january",
    summary: "no fed cut · about a month · high",
    legs: [
      {
        id: "fed-jan",
        kind: "event",
        line: "no · fed cuts in january · $25",
        reason: "pays out if the fed holds",
        amountUsd: "25.00",
        event: {
          question: "Will the Fed cut interest rates at its January 2027 meeting?",
          outcome: "no",
          priceCents: 71,
          closes: "2027-01-27T19:00:00.000Z",
        },
      },
    ],
    totalUsd: "25.00",
    maxLossUsd: "25.00",
    pricesNote: null,
    mode: "live",
    expiresAt: "2026-12-03T02:00:00.000Z",
  },
  {
    offerId: "expired",
    status: "expired",
    quote: "sol's doing 300 by friday",
    summary: "bullish SOL · days · high",
    legs: [{ id: "sol-perp", kind: "perp", line: "long SOL perp · $8", reason: "gains if sol goes up", amountUsd: "8.00" }],
    totalUsd: "8.00",
    maxLossUsd: "8.00",
    pricesNote: null,
    mode: "live",
    expiresAt: "2026-11-28T02:00:00.000Z",
  },
];

/** Who the mock's signed-in viewer is in each split. */
export const viewers: Record<string, string> = { thai: "maya", tacos: "jo", settled: "maya" };

/** `you` and `pay` are what the server sends a signed-in viewer; signed-out viewers get null. */
export const splits: SplitView[] = [
  {
    splitId: "thai",
    title: "thai place",
    totalUsd: "184.00",
    payerName: "sam",
    you: { shareUsd: "46.00", status: "owes" },
    people: [
      { name: "sam", shareUsd: "46.00", status: "payer" },
      { name: "maya", shareUsd: "46.00", status: "owes" },
      { name: "jo", shareUsd: "46.00", status: "paid" },
      { name: "lee", shareUsd: "46.00", status: "owes" },
    ],
    items: null,
    pay: { recipient: ADDRESSES.sam, amountUsd: "46.00", reference: ADDRESSES.thaiReference, usdcMint: USDC },
  },
  {
    splitId: "tacos",
    title: "taco tuesday",
    totalUsd: "70.88",
    payerName: "sam",
    you: { shareUsd: "19.33", status: "owes" },
    people: [
      { name: "sam", shareUsd: "20.62", status: "payer" },
      { name: "maya", shareUsd: "30.93", status: "paid" },
      { name: "jo", shareUsd: "19.33", status: "owes" },
    ],
    items: [
      { label: "al pastor tacos", amountUsd: "14.00", who: ["maya"] },
      { label: "carnitas tacos", amountUsd: "13.00", who: ["sam"] },
      { label: "fish tacos", amountUsd: "12.00", who: ["jo"] },
      { label: "guacamole", amountUsd: "9.00", who: ["sam", "maya", "jo"] },
      { label: "beer", amountUsd: "7.00", who: ["maya"] },
      { label: "tax and tip", amountUsd: "15.88", who: ["sam", "maya", "jo"] },
    ],
    pay: { recipient: ADDRESSES.sam, amountUsd: "19.33", reference: ADDRESSES.tacosReference, usdcMint: USDC },
  },
  {
    splitId: "settled",
    title: "groceries",
    totalUsd: "63.00",
    payerName: "jo",
    you: { shareUsd: "21.00", status: "paid" },
    people: [
      { name: "jo", shareUsd: "21.00", status: "payer" },
      { name: "maya", shareUsd: "21.00", status: "paid" },
      { name: "sam", shareUsd: "21.00", status: "paid" },
    ],
    items: null,
    pay: null,
  },
];
