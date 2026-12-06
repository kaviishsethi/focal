import { describe, expect, it } from "vitest";
import { computePairBalances, computeShares, formatCents, formatCentsDecimal, parseDollarsToCents } from "../../src/ledger/index.ts";
import type { SplitSpec, TabExpense, TabSettlement } from "../../src/ledger/index.ts";

describe("tab cents", () => {
  it("formats whole dollars and exact decimal cents", () => {
    expect([2100n, 2150n, 3333n, -1n].map(formatCents)).toEqual(["$21", "$21.50", "$33.33", "-$0.01"]);
    expect(formatCentsDecimal(2100n)).toBe("21.00");
    expect(formatCentsDecimal(-1n)).toBe("-0.01");
    expect(["21", "21.5", "33.33", "0.01"].map(parseDollarsToCents)).toEqual([2100n, 2150n, 3333n, 1n]);
    expect(["", "0", "0.00", "-3", "+4", "2e2", "1,000", "1.234", " 1", "1\n", "1."].map(parseDollarsToCents))
      .toEqual(Array(11).fill(null));
  });
});

function shares(spec: SplitSpec) {
  const split = computeShares("sam", spec);
  if (!split.ok) throw new Error(split.reason);
  expect(split.shares.reduce((sum, item) => sum + item.shareCents, 0n)).toBe(spec.totalCents);
  return [Object.fromEntries(split.shares.map(({ memberHandle, shareCents }) => [memberHandle, shareCents])), split.remainderCents];
}

describe("tab splits", () => {
  it("floors the other members' shares and leaves their extra pennies with the payer", () => {
    const three = ["sam", "maya", "dev"];
    expect(shares({ kind: "equal", totalCents: 10_000n, participantHandles: three }))
      .toEqual([{ sam: 3334n, maya: 3333n, dev: 3333n }, 1n]);
    expect(shares({ kind: "equal", totalCents: 1n, participantHandles: three }))
      .toEqual([{ sam: 1n, maya: 0n, dev: 0n }, 1n]);
    expect(shares({ kind: "equal", totalCents: 1000n, participantHandles: [...three, "jo", "amy", "bo", "ivy"] }))
      .toEqual([{ sam: 148n, maya: 142n, dev: 142n, jo: 142n, amy: 142n, bo: 142n, ivy: 142n }, 6n]);
    expect(shares({ kind: "equal", totalCents: 5n, participantHandles: ["maya", "jo", "dev"] }))
      .toEqual([{ dev: 2n, jo: 2n, maya: 1n }, 0n]);
  });

  it("keeps custom amounts exact and validates the declared total", () => {
    const amounts = [{ handle: "maya", cents: 2400n }, { handle: "dev", cents: 2500n }];
    expect(shares({ kind: "custom", totalCents: 5000n, amounts, payerIncluded: false }))
      .toEqual([{ maya: 2400n, dev: 2500n, sam: 100n }, 0n]);
    expect(shares({ kind: "custom", totalCents: 5000n, amounts: [...amounts, { handle: "sam", cents: 100n }], payerIncluded: true }))
      .toEqual([{ maya: 2400n, dev: 2500n, sam: 100n }, 0n]);
    expect(computeShares("sam", { kind: "custom", totalCents: 5000n, amounts, payerIncluded: true }))
      .toEqual({ ok: false, reason: "under_total" });
    expect(computeShares("sam", { kind: "custom", totalCents: 1000n, amounts, payerIncluded: false }))
      .toEqual({ ok: false, reason: "over_total" });
    expect(computeShares("sam", { kind: "custom", totalCents: 2n, amounts: [{ handle: "maya", cents: -1n }], payerIncluded: false }))
      .toEqual({ ok: false, reason: "negative_share" });
  });

  it("computes weight and percentage ratios with integer arithmetic", () => {
    expect(shares({
      kind: "weights", totalCents: 1002n,
      weights: [{ handle: "sam", weight: 1 }, { handle: "maya", weight: 2 }, { handle: "dev", weight: 1 }],
    })).toEqual([{ sam: 251n, maya: 501n, dev: 250n }, 1n]);
    expect(shares({
      kind: "weights", totalCents: 10_001n,
      weights: [{ handle: "sam", weight: 12.5 }, { handle: "maya", weight: 12.5 }, { handle: "dev", weight: 75 }],
    })).toEqual([{ sam: 1251n, maya: 1250n, dev: 7500n }, 1n]);
    expect(shares({
      kind: "weights", totalCents: 3n,
      weights: [{ handle: "maya", weight: 1e-7 }, { handle: "dev", weight: 1e-7 }],
    })).toEqual([{ maya: 1n, dev: 1n, sam: 1n }, 1n]);
    expect(computeShares("sam", { kind: "weights", totalCents: 3n, weights: [{ handle: "maya", weight: 0 }] }))
      .toEqual({ ok: false, reason: "invalid_weight" });
  });

  it("records an IOU and rejects self debt, duplicates, and empty splits", () => {
    expect(shares({ kind: "iou", totalCents: 4000n, debtorHandle: "maya" })).toEqual([{ maya: 4000n }, 0n]);
    expect(computeShares("sam", { kind: "iou", totalCents: 4000n, debtorHandle: "sam" }))
      .toEqual({ ok: false, reason: "self_iou" });
    expect(computeShares("sam", { kind: "equal", totalCents: 1n, participantHandles: ["sam", "maya", "maya"] }))
      .toEqual({ ok: false, reason: "duplicate_member" });
    expect(computeShares("sam", { kind: "equal", totalCents: 1n, participantHandles: ["sam"] }))
      .toEqual({ ok: false, reason: "no_others" });
  });
});

function expense(payerHandle: string, debtor: string, totalCents: bigint, createdAt: number, status: TabExpense["status"] = "open"): TabExpense {
  const id = String(createdAt);
  return {
    id, app: "imessage", groupId: "g", eventId: id, replyMessageId: null, payerHandle, label: "dinner", totalCents,
    status, createdAt, shares: [{ expenseId: id, memberHandle: debtor, shareCents: totalCents }],
  };
}

function settlement(status: TabSettlement["status"], rail: TabSettlement["rail"], amountCents: bigint, expiresAt = 20): TabSettlement {
  return {
    id: "s", app: "imessage", groupId: "g", requestEventId: "s", replyMessageId: null, confirmEventId: null,
    payerHandle: "maya", payeeHandle: "sam", amountCents, rail, purpose: "tab", status, note: null, createdAt: 9, expiresAt, settledAt: null,
    payerPrivyId: null, payeePrivyId: null, payerAddress: null, payeeAddress: null, commitment: null,
    messageHash: null, lastValidBlockHeight: null, signature: null,
  };
}

it("nets only open bills and settled payments within each pair, exposing active claims and holds", () => {
  const bills = [
    expense("maya", "sam", 1500n, 1),
    expense("sam", "maya", 4000n, 3),
    expense("dev", "sam", 1500n, 4),
    expense("dev", "maya", 999n, 5, "pending"),
    expense("sam", "maya", 999n, 6, "disputed"),
    expense("sam", "maya", 999n, 7, "void"),
  ];
  const payments = [
    settlement("settled", "external", 100n),
    settlement("prepared", "usdc", 700n),
    settlement("submitted", "usdc", 30n, 8),
    settlement("requested", "usdc", 200n),
    settlement("requested", "external", 200n),
    settlement("requested", "external", 250n, 8),
    { ...settlement("settled", "usdc", 1000n), purpose: "send" as const },
    { ...settlement("submitted", "usdc", 1000n), purpose: "send" as const },
  ];
  expect(computePairBalances(bills, payments, 9)).toEqual([
    { fromHandle: "maya", toHandle: "sam", amountCents: 2400n, oldestOpenAt: 3, pendingCents: 930n },
    { fromHandle: "sam", toHandle: "dev", amountCents: 1500n, oldestOpenAt: 4, pendingCents: 0n },
  ]);
  expect(computePairBalances([expense("sam", "maya", 100n, 2)], payments, 9)).toEqual([]);
});

it("starts the debt age again when a payment clears the pair and a newer bill reopens it", () => {
  const bills = [expense("sam", "maya", 2000n, 20), expense("sam", "maya", 4000n, 10)];
  const paid = { ...settlement("settled", "external", 4000n), settledAt: 15 };
  expect(computePairBalances(bills, [paid], 21)).toEqual([
    { fromHandle: "maya", toHandle: "sam", amountCents: 2000n, oldestOpenAt: 20, pendingCents: 0n },
  ]);
});

it("starts the debt age again when offsets reverse the balance", () => {
  const bills = [expense("sam", "maya", 4000n, 10), expense("maya", "sam", 6000n, 20), expense("sam", "maya", 3000n, 30)];
  expect(computePairBalances(bills, [], 31)).toEqual([
    { fromHandle: "maya", toHandle: "sam", amountCents: 1000n, oldestOpenAt: 30, pendingCents: 0n },
  ]);
});
