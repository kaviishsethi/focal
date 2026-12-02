import { describe, expect, it } from "vitest";
import { MICRO_PER_CENT, MICRO_PER_USD } from "../../src/basket/config.ts";
import { hasUnsafeNumber, matchToken, numberTokens, parseAmount, parsePercent } from "../../src/split/amount.ts";
import { paymentRequests } from "../../src/split/pay.ts";
import {
  allocate, applyIntent, changeMembers, claim, closeSeats, largestRemainder, OverLimit, setBill, setTip, StaleSplit, startSplit,
  unresolved,
} from "../../src/split/split.ts";
import { tipKeptText } from "../../src/split/text.ts";
import type { PostedReceipt, Receipt, Split, SplitIntent } from "../../src/split/types.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * MICRO_PER_CENT;
const wallet = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
// Every member of the split has a Bluff wallet.
const walletsOf = (split: Split) => new Map([split.payerId, ...split.memberIds].map((memberId) => [memberId, wallet]));

type Correction = Extract<SplitIntent, { kind: "correction" }>;

// A chat amount comes from message 1.
function start(fields: Partial<Extract<SplitIntent, { kind: "start" }>> = {}): Extract<SplitIntent, { kind: "start" }> {
  return { kind: "start", messageIds: ["1"], sourceMessageId: fields.total == null ? null : "1", payerId: "sam", memberIds: [], names: [],
    count: null, total: null, tip: null, ...fields };
}

// A receipt sam posted in message "r".
const posted = (read: Receipt, memberId = "sam"): PostedReceipt => ({ receipt: read, messageId: "r", memberId });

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
    expect(allocate(split)).toMatchObject({ shares: [{ memberId: "sam", amount: usd(46) }], seats: [usd(46), usd(46), usd(46)], unassigned: usd(138) });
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
    const split = startSplit(start({ memberIds: ["maya"] }), { id: "s", groupId: "g", receipt: posted(receipt) });
    if (!split) throw new Error("no split");
    expect(amounts(split)).toEqual({ sam: usd(19), maya: usd(19) });
  });
});

describe("a bare count and the recent speakers", () => {
  const at = (speakers: string[], receipt?: PostedReceipt) => ({ id: "s", groupId: "g", speakers, receipt });

  it("seats all four when exactly four members have spoken, the payer among them", () => {
    const split = startSplit(start({ total: usd(184), count: 4 }), at(["dev", "jo", "maya", "sam"]))!;
    expect(split).toMatchObject({ memberIds: ["sam", "dev", "jo", "maya"], openSeats: 0 });
    expect(unresolved(split, allocate(split))).toBe(false);
    expect(amounts(split)).toEqual({ sam: usd(46), dev: usd(46), jo: usd(46), maya: usd(46) });
  });

  it("counts the payer once, whether or not their own message is among the speakers", () => {
    expect(startSplit(start({ total: usd(184), count: 4 }), at(["dev", "jo", "maya"]))).toMatchObject({ openSeats: 0 });
    // A receipt posted without a caption isn't stored; its poster still pays and is counted.
    const read = startSplit(start({ count: 4, payerId: "maya" }), at(["dev", "jo", "maya"], posted(receipt)))!;
    expect(read).toMatchObject({ payerId: "sam", memberIds: ["sam", "maya", "dev", "jo"], openSeats: 0 });
  });

  it.each([
    ["five", ["dev", "jo", "kai", "maya", "sam"]],
    ["three", ["dev", "maya", "sam"]],
  ])("leaves the seats open with %s speakers", (_, speakers) => {
    const split = startSplit(start({ total: usd(184), count: 4 }), at(speakers))!;
    expect(split).toMatchObject({ memberIds: ["sam"], openSeats: 3 });
  });

  it("changes nothing when anyone is named or left out", () => {
    const four = ["dev", "jo", "maya", "sam"];
    expect(startSplit(start({ total: usd(184), count: 4, memberIds: ["maya"] }), at(four)))
      .toMatchObject({ memberIds: ["sam", "maya"], openSeats: 2 });
    expect(startSplit(start({ total: usd(184), count: 4, names: ["priya"] }), at(four)))
      .toMatchObject({ memberIds: ["sam"], openSeats: 3 });
    expect(startSplit(start({ total: usd(184), count: 4, leftOut: true }), at(four)))
      .toMatchObject({ memberIds: ["sam"], openSeats: 3 });
    expect(startSplit(start({ total: usd(184) }), at(four))).toMatchObject({ memberIds: ["sam"], openSeats: 0 });
  });
});

describe("itemised split", () => {
  const base = startSplit(start({ memberIds: ["maya", "dev"] }), { id: "s", groupId: "g", receipt: posted(receipt) });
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
    expect(() => paymentRequests(split, walletsOf(split))).toThrow("unclaimed");
  });

  it("puts a $0.01 item shared by three on the lowest member id", () => {
    const tiny: Split = { ...base, items: [{ id: "1", line: 0, label: "mint", amount: usd(0.01) }], tax: 0n, total: usd(0.01) };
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
    const base = startSplit(start({ memberIds: ["maya"] }), { id: "s", groupId: "g", receipt: posted(receipt) });
    if (!base) throw new Error("no split");
    const split = changeMembers(claim(claim(base, "1", ["maya"]), "2", ["maya", "sam"]), { remove: ["maya"] });
    expect(split.claims).toEqual({ "2": ["sam"] });
    expect(allocate(split).unclaimedItemIds).toEqual(["1", "3", "4"]);
  });

  it("restates the bill of a split said in the chat, keeping the tip", () => {
    const restated = setBill(setTip(even, { amount: usd(20) }), usd(194), "9");
    expect(restated.total).toBe(usd(214));
    const base = startSplit(start(), { id: "s", groupId: "g", receipt: posted(receipt) });
    if (!base) throw new Error("no split");
    expect(() => setBill(base, usd(40), "9")).toThrow();
  });

  it("applies validated intents", () => {
    const corrected = applyIntent(even, {
      kind: "correction", messageIds: ["2"], revision: 1, add: ["kai"], remove: ["jo"], total: usd(200), close: false,
    });
    expect(amounts(corrected)).toEqual({ sam: usd(50), maya: usd(50), dev: usd(50), kai: usd(50) });
    expect(corrected.revision).toBe(2);
    expect(applyIntent(even, { kind: "tip", messageIds: ["2"], revision: 1, tip: { bps: 1_000n } }).total).toBe(usd(202.4));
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
        receipt: posted({ merchant: null, items: lines, subtotal: itemSum, tax: tax ?? 0n, tip: tip ?? 0n, fees: fees ?? 0n, total }, payerId),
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
      if (!unresolved(split, allocation)) {
        const requests = paymentRequests(split, walletsOf(split));
        expect(requests.some((request) => request.memberId === split.payerId)).toBe(false);
        const payerShare = allocation.shares.find((share) => share.memberId === split.payerId)?.amount ?? 0n;
        expect(requests.reduce((a, request) => a + request.amount, 0n) + payerShare).toBe(split.total);
      }
    }
  });
});

describe("numbers in chat", () => {
  const kinds = (text: string) => numberTokens(text).map((token) => `${token.kind}:${token.text}`);

  it("parses receipt amounts as written, without guessing", () => {
    expect(["$184", "184", "$1,184.50", "46.5", "0.01"].map(parseAmount)).toEqual([usd(184), usd(184), usd(1184.5), usd(46.5), usd(0.01)]);
    expect(["184k", "$18.456", "1,84", "-5", "twelve", "", "$ 5"].map(parseAmount)).toEqual(Array(7).fill(undefined));
    expect(["20", "20%", "18.5"].map(parsePercent)).toEqual([2_000n, 2_000n, 1_850n]);
  });

  it("types each number by how it is written", () => {
    expect(kinds("dinner was $184, split 4")).toEqual(["money:184", "count:4"]);
    expect(kinds("it was $184.00. 184 dollars, 184 bucks")).toEqual(["money:184.00", "money:184", "money:184"]);
    expect(kinds("add 20% or 18.5 percent")).toEqual(["percent:20", "percent:18.5"]);
    expect(kinds("4 ways, 4 of us, between 4, split four ways")).toEqual(["count:4", "count:4", "count:4", "count:four"]);
    expect(kinds("cab was 42 split 3 ways plus 15% tip")).toEqual(["money:42", "count:3", "percent:15"]);
  });

  it("counts a bare number as money only when the message is about a bill", () => {
    expect(kinds("it was 184")).toEqual([]);
    expect(kinds("let's tip 30")).toEqual([]);
    for (const word of ["split", "owe", "total", "bill"]) expect(kinds(`184 ${word}`)).toEqual(["money:184"]);
  });

  it("finds no number in a negative, another currency, a multiplier or a larger token", () => {
    for (const text of ["-$184 split", "$-184 split", "-184 split", "€184 split", "£184 split", "184 CAD split", "184 eur split",
      "C$184 split", "$2k split", "2k split", "$1.2m split", "2 grand split", "184k split", "4th split", "12:30 split",
      "a184 split", "$18.456 split", "1,84 split", "$ 5 split", "4.5 ways"]) {
      expect(kinds(text), text).toEqual([]);
    }
    expect(kinds("split 4.50")).toEqual([]);
    expect(kinds("the bill was 4.50.")).toEqual(["money:4.50"]);
  });

  it("gives money a role from the words around it: a tip within 3 words of \"tip\", \"tipped\" or \"gratuity\", else the bill", () => {
    const roles = (text: string) => numberTokens(text).map((token) => `${token.kind}:${token.text}:${token.role}`);
    expect(roles("$184 with a $20 tip")).toEqual(["money:184:bill", "money:20:tip"]);
    expect(roles("dinner was $184, tip was $20")).toEqual(["money:184:bill", "money:20:tip"]);
    expect(roles("tipped $15 on $90")).toEqual(["money:15:tip", "money:90:tip"]);
    expect(roles("$90 plus $12 gratuity")).toEqual(["money:90:tip", "money:12:tip"]);
    expect(roles("add 20%, split 4")).toEqual(["percent:20:tip", "count:4:other"]);
    expect(roles("add 20% more time")).toEqual(["percent:20:other"]);
    expect(roles("we went 184% over budget")).toEqual(["percent:184:other"]);
    expect(roles("cab was 42 split 3 ways plus 15% tip")).toEqual(["money:42:bill", "count:3:other", "percent:15:tip"]);
  });

  it("keeps a spaced unit with its number, and flags negative and foreign amounts", () => {
    expect(kinds("the bill was 184 %")).toEqual(["percent:184"]);
    expect(kinds("184 usd split")).toEqual(["money:184"]);
    for (const text of ["184 NZD split", "bill 184 nzd", "\u2212 $184 split", "\u2212$184 split", "- $184 split", "-$184 split",
      "($184) split", "€184 split", "184 € split", "184€ split", "C$184 split", "$2k split", "2 grand split", "184 CAD split"]) {
      expect(hasUnsafeNumber(text), text).toBe(true);
    }
    for (const text of ["$184 split 4", "split 4, 12:30 tomorrow", "4th time", "add 20%", "184 % split"]) {
      expect(hasUnsafeNumber(text), text).toBe(false);
    }
    // NFKC: fullwidth digits are digits.
    expect(kinds("split ４ ways, $１８４")).toEqual(["count:4", "money:184"]);
  });

  it("matches a model field only to a token of the right kind, as written", () => {
    const tokens = numberTokens("i paid $184, split 4, add 20%");
    expect(matchToken(tokens, "money", "$184")?.value).toBe(usd(184));
    expect(matchToken(tokens, "money", "184")?.value).toBe(usd(184));
    expect(matchToken(tokens, "money", "$184.00")).toBeUndefined();
    expect(matchToken(tokens, "money", "4")).toBeUndefined();
    expect(matchToken(tokens, "money", "20")).toBeUndefined();
    expect(matchToken(tokens, "count", "4")?.value).toBe(4n);
    expect(matchToken(tokens, "count", "184")).toBeUndefined();
    expect(matchToken(tokens, "percent", "20%")?.value).toBe(2_000n);
    expect(matchToken(tokens, "percent", "4")).toBeUndefined();
    expect(matchToken(numberTokens("dinner was $4, split with maya"), "count", "4")).toBeUndefined();
    expect(matchToken(numberTokens("184% split 4"), "money", "184")).toBeUndefined();
    expect(matchToken(numberTokens("the bill was 184 %"), "money", "184")).toBeUndefined();
    const tipped = numberTokens("$184 with a $20 tip");
    expect(matchToken(tipped, "money", "$20", "bill")).toBeUndefined();
    expect(matchToken(tipped, "money", "$184", "tip")).toBeUndefined();
    expect(matchToken(tipped, "money", "$20", "tip")?.value).toBe(usd(20));
  });
});

describe("revisions", () => {
  it("start at 1 and go up on every change: claim, tip, correction and member change", () => {
    const split = startSplit(start({ total: usd(100), memberIds: ["maya"] }), { id: "s", groupId: "g" });
    if (!split) throw new Error("no split");
    expect(split.revision).toBe(1);
    const tipped = setTip(split, { bps: 2_000n });
    const changed = changeMembers(tipped, { add: ["dev"] });
    const restated = setBill(changed, usd(50), "9");
    const claimed = claim(restated, "1", ["maya"]);
    expect([tipped, changed, restated, claimed].map((next) => next.revision)).toEqual([2, 3, 4, 5]);
    expect(applyIntent(claimed, { kind: "tip", messageIds: ["2"], revision: 5, tip: { amount: usd(5) } }).revision).toBe(6);
    expect(startSplit(start({ total: usd(100), tip: { bps: 1_000n } }), { id: "s", groupId: "g" })?.revision).toBe(1);
  });

  it("stay put on a change that changes nothing: re-adding a member who's in, restating the same bill", () => {
    const split = startSplit(start({ total: usd(100), memberIds: ["maya"] }), { id: "s", groupId: "g" })!;
    expect(changeMembers(split, { add: ["maya"] })).toBe(split);
    expect(setBill(split, usd(100), "9")).toBe(split);
    expect(setTip(split, { amount: 0n })).toBe(split);
    expect(claim(claim(split, "1", ["maya"]), "1", ["maya"]).revision).toBe(2);
    const again: Correction = { kind: "correction", messageIds: ["2"], revision: 1, add: ["maya"], remove: [], total: usd(100), close: false };
    expect(applyIntent(split, again)).toBe(split);
  });

  it("refuse an intent read against another revision, even one that would make a newer revision", () => {
    const split = startSplit(start({ total: usd(100), memberIds: ["maya"] }), { id: "s", groupId: "g" })!;
    const corrected = applyIntent(split, { kind: "correction", messageIds: ["2"], revision: 1, add: [], remove: [], total: usd(60), close: false });
    expect(corrected.revision).toBe(2);
    // The reviewer's case: a delayed correction read at revision 1 re-adds maya and restates $100.
    const delayed: Correction = { kind: "correction", messageIds: ["3"], revision: 1, add: ["maya"], remove: [], total: usd(100), close: false };
    expect(() => applyIntent(corrected, delayed)).toThrow(StaleSplit);
    expect(() => applyIntent(corrected, { kind: "tip", messageIds: ["3"], revision: 3, tip: { bps: 1_000n } })).toThrow(StaleSplit);
  });
});

describe("nothing requested while anything is open", () => {
  it("refuses a $0.02 three-way split with two known members, though the open seat's share rounds to nothing", () => {
    const split = startSplit(start({ total: usd(0.02), memberIds: ["maya"], count: 3 }), { id: "s", groupId: "g" });
    if (!split) throw new Error("no split");
    const allocation = allocate(split);
    expect(allocation).toMatchObject({ seats: [0n], unassigned: 0n });
    expect(unresolved(split, allocation)).toBe(true);
    expect(() => paymentRequests(split, walletsOf(split))).toThrow("open seats");
  });

  it("refuses while a free item is unclaimed", () => {
    const free: Receipt = { ...receipt, items: [...receipt.items, { label: "Water", quantity: 1, amount: 0n }] };
    const base = startSplit(start({ memberIds: ["maya"] }), { id: "s", groupId: "g", receipt: posted(free) });
    if (!base) throw new Error("no split");
    const split = claim(claim(claim(claim(base, "1", ["maya"]), "2", ["maya"]), "3", ["sam"]), "4", ["sam"]);
    const allocation = allocate(split);
    expect([allocation.unassigned, allocation.unclaimedItemIds]).toEqual([0n, ["5"]]);
    expect(() => paymentRequests(split, walletsOf(split))).toThrow("unclaimed");
  });

  it("gives each open seat its own weight: $0.06 over two members and two seats is 2, 2, 1, 1 cents", () => {
    const split = startSplit(start({ total: usd(0.06), payerId: "b", memberIds: ["a"], count: 4 }), { id: "s", groupId: "g" });
    if (!split) throw new Error("no split");
    const allocation = allocate(split);
    expect(allocation.shares).toEqual([{ memberId: "b", amount: usd(0.02) }, { memberId: "a", amount: usd(0.02) }]);
    expect(allocation.seats).toEqual([usd(0.01), usd(0.01)]);
    // The same whatever order members came in: ties go to members by id, then to seats.
    expect(allocate({ ...split, memberIds: ["a", "b"] }).shares.map((share) => share.amount)).toEqual([usd(0.02), usd(0.02)]);
  });

  it("seats a claimant who wasn't in yet, once, and keeps the other seats open", () => {
    const base = startSplit(start({ count: 4 }), { id: "s", groupId: "g", receipt: posted(receipt) });
    if (!base) throw new Error("no split");
    const split = claim(base, "1", ["maya"]);
    expect([split.mode, split.openSeats]).toEqual(["itemised", 2]);
    // sam was in from the start, and maya already has her seat.
    expect(claim(claim(split, "2", ["sam"]), "3", ["maya"]).openSeats).toBe(2);
    expect(() => paymentRequests(split, walletsOf(split))).toThrow("open seats");
    expect(changeMembers(split, { add: ["dev"] }).openSeats).toBe(1);
    // "maya was there too" after her claim: she's in, so it changes nothing.
    expect(changeMembers(split, { add: ["maya"] })).toBe(split);
  });

  it("fills the seat of a claimant who joined, so \"jo was there too\" leaves nothing open (the reviewer's case)", () => {
    const one: Receipt = { ...receipt, items: [{ label: "Steak", quantity: 1, amount: usd(30) }, { label: "Water", quantity: 1, amount: usd(8) }], subtotal: usd(38), tax: 0n };
    const base = startSplit(start({ memberIds: ["maya"], count: 3 }), { id: "s", groupId: "g", receipt: posted(one) })!;
    const guest = claim(base, "1", ["jo"]);
    expect([guest.memberIds, guest.openSeats]).toEqual([["sam", "maya", "jo"], 0]);
    const seated = changeMembers(claim(guest, "2", ["sam"]), { add: ["jo"] });
    expect(seated.openSeats).toBe(0);
    expect(paymentRequests(seated, walletsOf(seated)).map((request) => [request.memberId, request.amount])).toEqual([["jo", usd(30)]]);
  });

  it("closes the open seats on \"it was just us\", so the bill splits over the members named", () => {
    const split = startSplit(start({ total: usd(90), memberIds: ["maya"], count: 4 }), { id: "s", groupId: "g" })!;
    const closed = closeSeats(split);
    expect([closed.openSeats, closed.revision]).toEqual([0, 2]);
    expect(amounts(closed)).toEqual({ sam: usd(45), maya: usd(45) });
    expect(closeSeats(closed)).toBe(closed);
    const intent: Correction = { kind: "correction", messageIds: ["2"], revision: 1, add: [], remove: [], total: null, close: true };
    expect(applyIntent(split, intent)).toEqual(closed);
  });
});

describe("corrections know their source", () => {
  it("never restates a receipt's total, even a one-item receipt", () => {
    const one: Receipt = { merchant: null, items: [{ label: "Pizza", quantity: 1, amount: usd(30) }], subtotal: usd(30), tax: 0n, tip: 0n, fees: 0n, total: usd(30) };
    const split = startSplit(start({ memberIds: ["maya"] }), { id: "s", groupId: "g", receipt: posted(one) });
    if (!split) throw new Error("no split");
    expect(split.source).toBe("receipt");
    expect(() => setBill(split, usd(20), "9")).toThrow("chat");
  });

  it("recomputes a percent tip on the corrected bill: $100 + 20% corrected to $50 is $60", () => {
    const split = startSplit(start({ total: usd(100), memberIds: ["maya"], tip: { bps: 2_000n } }), { id: "s", groupId: "g" });
    if (!split) throw new Error("no split");
    expect(split.total).toBe(usd(120));
    const corrected = applyIntent(split, { kind: "correction", messageIds: ["2"], revision: 1, add: [], remove: [], total: usd(50), close: false });
    expect([corrected.tip, corrected.total]).toEqual([usd(10), usd(60)]);
    expect(tipKeptText(corrected)).toBeUndefined();
  });

  it("keeps a fixed tip, and says so", () => {
    const split = setTip(startSplit(start({ total: usd(100), memberIds: ["maya"] }), { id: "s", groupId: "g" })!, { amount: usd(20) });
    const corrected = setBill(split, usd(50), "9");
    expect(corrected.total).toBe(usd(70));
    expect(tipKeptText(corrected)).toBe("the $20 tip stays.");
  });
});

describe("bounds", () => {
  it("rejects a $40 trillion bill, and any total over $10,000", () => {
    expect(() => startSplit(start({ total: usd(40e12) }), { id: "s", groupId: "g" })).toThrow(OverLimit);
    expect(() => startSplit(start({ total: usd(10_000.01) }), { id: "s", groupId: "g" })).toThrow(OverLimit);
    const top = startSplit(start({ total: usd(10_000) }), { id: "s", groupId: "g" });
    if (!top) throw new Error("no split");
    expect(() => setTip(top, { amount: usd(0.01) })).toThrow(OverLimit);
  });
});
