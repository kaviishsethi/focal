import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MICRO_PER_CENT } from "../../src/basket/config.ts";
import { splitConfig } from "../../src/split/config.ts";
import { base58, fromBase58, isPublicKey, newReference, paymentRequests, usdcAmount } from "../../src/split/pay.ts";
import { allocate, changeMembers, startSplit } from "../../src/split/split.ts";
import { SplitStorage } from "../../src/split/storage.ts";
import { askText, requestText, summaryText, unreadableText } from "../../src/split/text.ts";
import type { Receipt, Split } from "../../src/split/types.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * MICRO_PER_CENT;
const wallet = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const names = new Map([["sam", "Sam"], ["maya", "maya"], ["dev", "dev 🔥"], ["jo", "Jo!"]]);

function even(total: number, memberIds: string[], fields: Partial<Split> = {}): Split {
  const split = startSplit({ kind: "start", messageIds: ["1"], payerId: "sam", memberIds, names: [], count: null, total: usd(total), tip: null },
    { id: "split-1", groupId: "group-1" });
  if (!split) throw new Error("no split");
  return { ...split, ...fields };
}

describe("solana pay requests", () => {
  it("uses the USDC mint on Solana mainnet", () => {
    expect(splitConfig.usdcMint).toBe("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    expect(isPublicKey(splitConfig.usdcMint)).toBe(true);
  });

  it("writes one transfer request per member who owes, to the payer, for exactly their share", () => {
    const split = even(100, ["maya", "dev"]);
    const requests = paymentRequests(split, allocate(split), wallet);
    expect(requests.map((request) => [request.memberId, request.amount])).toEqual([["maya", usd(33.33)], ["dev", usd(33.34)]]);
    const [maya] = requests;
    if (!maya) throw new Error("no request");
    expect(maya.url).toBe(
      `solana:${wallet}?amount=33.33&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&reference=${maya.reference}`
        + "&label=Bluff&message=bill%20split",
    );
    const url = new URL(maya.url);
    expect(url.protocol).toBe("solana:");
    expect(url.pathname).toBe(wallet);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      amount: "33.33", "spl-token": splitConfig.usdcMint, reference: maya.reference, label: "Bluff", message: "bill split",
    });
  });

  it("never asks the payer, or anyone whose share is zero", () => {
    const split = even(0.01, ["maya", "dev"]);
    const requests = paymentRequests(split, allocate(split), wallet);
    expect(requests.map((request) => request.memberId)).toEqual(["dev"]);
    expect(paymentRequests(even(10, []), allocate(even(10, [])), wallet)).toEqual([]);
  });

  it("writes amounts as plain decimals with at most 6 places", () => {
    expect([usd(46), usd(52.3), usd(0.01), usd(1184.5), 1n].map(usdcAmount)).toEqual(["46", "52.3", "0.01", "1184.5", "0.000001"]);
    expect(() => usdcAmount(0n)).toThrow();
  });

  it("gives every request a fresh ed25519 public key as its reference", () => {
    const references = Array.from({ length: 50 }, newReference);
    expect(new Set(references).size).toBe(50);
    for (const reference of references) expect(fromBase58(reference)?.length).toBe(32);
  });

  it("refuses a split with anything unassigned, or a wallet that isn't a public key", () => {
    const open = even(184, [], { openSeats: 3 });
    expect(() => paymentRequests(open, allocate(open), wallet)).toThrow("unassigned");
    const split = even(10, ["maya"]);
    expect(() => paymentRequests(split, allocate(split), "not-a-wallet")).toThrow("public key");
    expect(() => paymentRequests(split, allocate(split), "1111")).toThrow("public key");
  });

  it("round-trips base58, leading zeros included", () => {
    const bytes = Uint8Array.from([0, 0, 1, 2, 255, ...Array(27).fill(7)]);
    expect(fromBase58(base58(bytes))).toEqual(bytes);
    expect(base58(new Uint8Array(32))).toBe("11111111111111111111111111111111");
    expect(fromBase58("0OIl")).toBeUndefined();
  });
});

describe("storing references", () => {
  it("keeps every reference, voiding a split's earlier requests when it is re-split", () => {
    const storage = new SplitStorage(new DatabaseSync(":memory:"));
    const split = even(90, ["maya", "dev"]);
    const first = paymentRequests(split, allocate(split), wallet);
    storage.addRequests(split.id, first, 1_000);
    const resplit = changeMembers(split, { remove: ["dev"] });
    const second = paymentRequests(resplit, allocate(resplit), wallet);
    storage.addRequests(split.id, second, 2_000);

    expect(storage.openRequests(split.id)).toEqual([{
      reference: second[0]?.reference, splitId: "split-1", groupId: "group-1", memberId: "maya", recipient: wallet,
      mint: splitConfig.usdcMint, amount: usd(45), createdAt: 2_000, voidedAt: null,
    }]);
    expect(storage.request(first[0]?.reference ?? "")).toMatchObject({ memberId: "maya", amount: usd(30), voidedAt: 2_000 });
    expect(() => storage.addRequests("other", second, 3_000)).toThrow("another split");
    expect(() => storage.addRequests(split.id, [...second, ...second], 3_000)).toThrow();
    expect(storage.openRequests(split.id)).toHaveLength(1);
  });
});

describe("text", () => {
  const voice = (line: string) => {
    expect(line).toBe(line.toLowerCase());
    expect(line).not.toMatch(/[!\p{Extended_Pictographic}]/u);
  };

  it("says the split like the character bible", () => {
    const split = even(184, ["maya", "dev", "jo"], { merchant: "The Thai Place" });
    const line = summaryText(split, allocate(split), names);
    expect(line).toBe("$184 at the thai place. $46 each. sam's covered.");
    voice(line);
  });

  it("names each member when shares differ", () => {
    const split = even(100, ["maya", "dev"]);
    const line = summaryText(split, allocate(split), names);
    expect(line).toBe("$100. maya $33.33, dev $33.34. sam's covered.");
    voice(line);
  });

  it("asks each member to pay their share", () => {
    expect(requestText("Maya", usd(52.3))).toBe("maya, you're $52.30. tap to pay.");
    voice(requestText("Jo! 🎉", usd(5)));
  });

  it("asks about the first unclaimed item, by its place among items with the same name", () => {
    const receipt: Receipt = {
      merchant: null, items: [{ label: "Tacos", quantity: 1, amount: usd(12) }, { label: "Beer", quantity: 2, amount: usd(14) }],
      subtotal: usd(26), tax: 0n, tip: 0n, fees: 0n, total: usd(26),
    };
    const base = startSplit({ kind: "start", messageIds: ["1"], payerId: "sam", memberIds: [], names: [], count: null, total: null, tip: null },
      { id: "s", groupId: "g", receipt });
    if (!base) throw new Error("no split");
    const claimed: Split = { ...base, mode: "itemised", claims: { "1": ["sam"], "2": ["maya"] } };
    expect(askText(claimed, allocate(claimed))).toBe("who had the second beer");
    const seats = even(184, [], { openSeats: 3 });
    expect(askText(seats, allocate(seats))).toBe("who else was in");
    const done = even(184, ["maya"]);
    expect(askText(done, allocate(done))).toBeUndefined();
    voice(unreadableText());
  });

  it("only sums up a split with nothing unassigned", () => {
    const seats = even(184, [], { openSeats: 3 });
    expect(() => summaryText(seats, allocate(seats), names)).toThrow("unassigned");
  });
});
