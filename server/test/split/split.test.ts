import { describe, expect, it } from "vitest";
import { MICRO_PER_CENT, MICRO_PER_USD } from "../../src/basket/config.ts";
import { appearsIn, parseAmount, parseCount, parsePercent } from "../../src/split/amount.ts";
import { paymentRequests } from "../../src/split/pay.ts";
import { allocate, applyIntent, changeMembers, claim, largestRemainder, setBill, setTip, startSplit } from "../../src/split/split.ts";
import type { Receipt, Split, SplitIntent } from "../../src/split/types.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * MICRO_PER_CENT;
const wallet = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

function start(fields: Partial<Extract<SplitIntent, { kind: "start" }>> = {}): Extract<SplitIntent, { kind: "start" }> {
  return { kind: "start", messageIds: ["1"], payerId: "sam", memberIds: [], names: [], count: null, total: null, tip: null, ...fields };
}

const receipt: Receipt = {
  merchant: "Taqueria",
  items: [
    { label: "Tacos", quantity: 1, amount: usd(12) },
    { label: "Nachos", quantity: 1, amount: usd(9) },
    { label: "Beer", quantity: 2, amount: usd(13.99) },
  ],
  subtotal: usd(34.99),
  tax: usd(3.01),
  tip: 0n,
  fees: 0n,
  total: usd(38),
};

function amounts(split: Split): Record<string, bigint> {
  return Object.fromEntries(allocate(split).shares.map((share) => [share.memberId, share.amount]));
}

describe("largest remainder", () => {
  it("adds up exactly and breaks ties by position", () => {
    expect(largestRemainder(10_000n, [1n, 1n, 1n])).toEqual([3_334n, 3_333n, 3_333n]);
    expect(largestRemainder(1n, [1n, 1n, 1n])).toEqual([1n, 0n, 0n]);
    expect(largestRemainder(5n, [0n, 3n, 1n])).toEqual([0n, 4n, 1n]);
  });

  it("refuses to divide by nothing", () => {
    expect(() => largestRemainder(5n, [0n, 0n])).toThrow();
  });
});

describe("even split", () => {
  it("splits $100 three ways as 33.34, 33.33, 33.33, the extra cent to the lowest member id", () => {
    const split = startSplit(start({ total: usd(100), payerId: "b", memberIds: ["c", "a"] }), { id: "s", groupId: "g" });
    if (!split) throw new Error("no split");
    expect(amounts(split)).toEqual({ a: usd(33.34), b: usd(33.33), c: usd(33.33) });
    expect(allocate(split).unassigned).toBe(0n);
  });

  it("splits $184 four ways with only a count: the payer is in, three seats are open and unassigned", () => {
    const split = startSplit(start({ total: usd(184), count: 4 }), { id: "s", groupId: "g" });
    if (!split) throw new Error("no split");
    expect(split.openSeats).toBe(3);
    expect(allocate(split)).toMatchObject({ shares: [{ memberId: "sam", amount: usd(46) }], unassigned: usd(138) });
    const filled = changeMembers(split, { add: ["maya", "dev", "jo"] });
    expect(filled.openSeats).toBe(0);
    expect(amounts(filled)).toEqual({ sam: usd(46), maya: usd(46), dev: usd(46), jo: usd(46) });
  });

  it("covers the named members, and holds a seat for a name with no member id", () => {
    const split = startSplit(start({ total: usd(90), memberIds: ["maya"], names: ["priya"] }), { id: "s", groupId: "g" });
    if (!split) throw new Error("no split");
    expect(allocate(split)).toMatchObject({ unassigned: usd(30) });
    expect(() => startSplit(start({ total: usd(90), memberIds: ["maya", "dev"], count: 2 }), { id: "s", groupId: "g" })).toThrow();
  });

  it("needs an amount or a receipt", () => {
    expect(startSplit(start(), { id: "s", groupId: "g" })).toBeUndefined();
  });

  it("splits a whole receipt evenly, tax included", () => {
    const split = startSplit(start({ memberIds: ["maya"] }), { id: "s", groupId: "g", receipt });
    if (!split) throw new Error("no split");
    expect(amounts(split)).toEqual({ sam: usd(19), maya: usd(19) });
  });
});

describe("itemised split", () => {
  const base = startSplit(start({ memberIds: ["maya", "dev"] }), { id: "s", groupId: "g", receipt });
  if (!base) throw new Error("no split");

  it("gives each unit of a quantity line its own item, splitting the price to the cent", () => {
    expect(base.items.map((item) => [item.label, item.amount])).toEqual([
      ["Tacos", usd(12)], ["Nachos", usd(9)], ["Beer", usd(7)], ["Beer", usd(6.99)],
    ]);
  });

  it("divides shared items equally and spreads tax in proportion to item subtotals", () => {
    let split = claim(base, "1", ["maya"]);
    split = claim(split, "2", ["maya", "dev"]);
    split = claim(split, "3", ["sam"]);
    split = claim(split, "4", ["dev"]);
    // Items: maya 12 + 4.5 = 16.5, dev 4.5 + 6.99 = 11.49, sam 7, of 34.99; the total 38 scales each.
    const shares = amounts(split);
    expect(shares).toEqual({ sam: usd(7.6), maya: usd(17.92), dev: usd(12.48) });
    expect(Object.values(shares).reduce((a, b) => a + b)).toBe(usd(38));
    expect(allocate(split).unassigned).toBe(0n);
  });

  it("leaves unclaimed items, with their tax, unassigned instead of spreading them", () => {
    const split = claim(claim(base, "1", ["maya"]), "3", ["sam"]);
    const allocation = allocate(split);
    expect(allocation.unclaimedItemIds).toEqual(["2", "4"]);
    expect(allocation.shares.find((share) => share.memberId === "maya")?.amount).toBe(usd(13.03));
    expect(allocation.shares.find((share) => share.memberId === "dev")?.amount).toBe(0n);
    expect(allocation.shares.reduce((a, share) => a + share.amount, 0n) + allocation.unassigned).toBe(usd(38));
    expect(() => paymentRequests(split, allocation, wallet)).toThrow("unassigned");
  });

  it("puts a $0.01 item shared by three on the lowest member id", () => {
    const tiny: Split = { ...base, items: [{ id: "1", label: "mint", amount: usd(0.01) }], tax: 0n, total: usd(0.01) };
    expect(amounts(claim(tiny, "1", ["maya", "sam", "dev"]))).toEqual({ sam: 0n, maya: 0n, dev: usd(0.01) });
  });

  it("adds claimants to the split", () => {
    expect(claim(base, "1", ["jo"]).memberIds).toEqual(["sam", "maya", "dev", "jo"]);
  });
});

describe("changing a split", () => {
  const even = startSplit(start({ total: usd(184), memberIds: ["maya", "dev", "jo"] }), { id: "s", groupId: "g" });
  if (!even) throw new Error("no split");

  it("adds a tip as a percent of the subtotal, half up to the cent, replacing any earlier tip", () => {
    const tipped = setTip(even, { bps: 2_000n });
    expect([tipped.tip, tipped.total]).toEqual([usd(36.8), usd(220.8)]);
    expect(setTip(tipped, { bps: 1_800n }).total).toBe(usd(217.12));
    expect(setTip(tipped, { amount: usd(30) }).total).toBe(usd(214));
    const odd = startSplit(start({ total: usd(10.25) }), { id: "s", groupId: "g" });
    if (!odd) throw new Error("no split");
    expect(setTip(odd, { bps: 1_000n }).tip).toBe(usd(1.03));
  });

  it("re-splits after someone wasn't there", () => {
    expect(amounts(changeMembers(even, { remove: ["jo"] }))).toEqual({ sam: usd(61.33), maya: usd(61.33), dev: usd(61.34) });
  });

  it("gives a removed member's items back to unassigned", () => {
    const base = startSplit(start({ memberIds: ["maya"] }), { id: "s", groupId: "g", receipt });
    if (!base) throw new Error("no split");
    const split = changeMembers(claim(claim(base, "1", ["maya"]), "2", ["maya", "sam"]), { remove: ["maya"] });
    expect(split.claims).toEqual({ "2": ["sam"] });
    expect(allocate(split).unclaimedItemIds).toEqual(["1", "3", "4"]);
  });

  it("restates the bill of a split said in the chat, keeping the tip", () => {
    const restated = setBill(setTip(even, { amount: usd(20) }), usd(194));
    expect(restated.total).toBe(usd(214));
    const base = startSplit(start(), { id: "s", groupId: "g", receipt });
    if (!base) throw new Error("no split");
    expect(() => setBill(base, usd(40))).toThrow();
  });

  it("applies validated intents", () => {
    const corrected = applyIntent(even, { kind: "correction", messageIds: ["2"], add: ["kai"], remove: ["jo"], total: usd(200) });
    expect(amounts(corrected)).toEqual({ sam: usd(50), maya: usd(50), dev: usd(50), kai: usd(50) });
    expect(applyIntent(even, { kind: "tip", messageIds: ["2"], tip: { bps: 1_000n } }).total).toBe(usd(202.4));
  });
});

// Mulberry32: a small seeded PRNG, so a failure always replays.
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe("invariant", () => {
  it("holds for 2,000 random splits: shares and unassigned add up to the total, each share is whole cents, within a cent of exact, and never negative; the payer is never requested", () => {
    const next = random(20261202);
    const int = (below: number) => Math.floor(next() * below);
    for (let run = 0; run < 2_000; run += 1) {
      const people = Array.from({ length: 1 + int(8) }, (_, index) => `m${int(1_000)}-${index}`);
      const payerId = people[0] ?? "m";
      const lines = Array.from({ length: 1 + int(10) }, (_, index) => ({
        label: `item ${index % 3}`, quantity: 1 + int(3), amount: BigInt(int(20_000)) * MICRO_PER_CENT,
      }));
      if (lines.every((line) => line.amount === 0n)) lines[0] = { label: "item", quantity: 1, amount: MICRO_PER_USD };
      const itemSum = lines.reduce((a, line) => a + line.amount, 0n);
      const [tax, tip, fees] = [int(3_000), int(5_000), int(500)].map((cents) => BigInt(cents) * MICRO_PER_CENT);
      const total = itemSum + (tax ?? 0n) + (tip ?? 0n) + (fees ?? 0n);
      let split = startSplit(start({ payerId, memberIds: people.slice(1, 1 + int(people.length)), count: null }), {
        id: "s", groupId: "g",
        receipt: { merchant: null, items: lines, subtotal: itemSum, tax: tax ?? 0n, tip: tip ?? 0n, fees: fees ?? 0n, total },
      });
      if (!split) throw new Error("no split");
      if (next() < 0.7) {
        for (const item of split.items) {
          const claimants = people.filter(() => next() < 0.3);
          if (claimants.length) split = claim(split, item.id, claimants);
        }
      } else {
        split = { ...split, openSeats: int(3) };
      }
      if (next() < 0.3) split = setTip(split, { bps: BigInt(int(3_000)) });
      if (next() < 0.2) split = changeMembers(split, { remove: people.filter(() => next() < 0.3) });

      const allocation = allocate(split);
      const sum = allocation.shares.reduce((a, share) => a + share.amount, 0n) + allocation.unassigned;
      expect(sum).toBe(split.total);
      for (const share of [...allocation.shares, { memberId: "", amount: allocation.unassigned }]) {
        expect(share.amount >= 0n && share.amount % MICRO_PER_CENT === 0n).toBe(true);
      }
      // Each member's share is within a cent of their exact share, so rounding never moves more than the cent.
      if (split.mode === "even") {
        const seats = BigInt(split.memberIds.length + split.openSeats);
        for (const share of allocation.shares) {
          const exact = split.total / (seats || 1n);
          expect(share.amount - exact < MICRO_PER_CENT && exact - share.amount < MICRO_PER_CENT).toBe(true);
        }
      }
      // Deterministic, whatever order members were added in.
      expect(allocate({ ...split, memberIds: [...split.memberIds].reverse() }).shares
        .map((share) => [share.memberId, share.amount]).sort())
        .toEqual(allocation.shares.map((share) => [share.memberId, share.amount]).sort());
      if (allocation.unassigned === 0n) {
        const requests = paymentRequests(split, allocation, wallet);
        expect(requests.some((request) => request.memberId === split.payerId)).toBe(false);
        const payerShare = allocation.shares.find((share) => share.memberId === split.payerId)?.amount ?? 0n;
        expect(requests.reduce((a, request) => a + request.amount, 0n) + payerShare).toBe(split.total);
      }
    }
  });
});

describe("amounts in chat", () => {
  it("parses dollars as written, without guessing", () => {
    expect(["$184", "184", "$1,184.50", "46.5", "0.01"].map(parseAmount)).toEqual([usd(184), usd(184), usd(1184.5), usd(46.5), usd(0.01)]);
    expect(["184k", "$18.456", "1,84", "-5", "twelve", "", "$ 5"].map(parseAmount)).toEqual(Array(7).fill(undefined));
    expect(["20", "20%", "18.5"].map(parsePercent)).toEqual([2_000n, 2_000n, 1_850n]);
    expect(["4", "four", "Four", "1.5", "a few"].map(parseCount)).toEqual([4, 4, 4, undefined, undefined]);
  });

  it("finds a number only as a whole number in the message", () => {
    const text = "dinner was $184.50, split 4. tip 2k";
    expect(["$184.50", "184.50", "4"].map((token) => appearsIn(text, token))).toEqual([true, true, true]);
    expect(["184", "18", "84.50", "$184.5", "2", "", " "].map((token) => appearsIn(text, token))).toEqual(Array(7).fill(false));
    expect(appearsIn("it was 184, split four", "184")).toBe(true);
  });
});
