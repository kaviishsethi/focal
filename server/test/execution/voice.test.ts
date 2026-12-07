import { describe, expect, it } from "vitest";
import { basketLines, boughtLine } from "../../src/bot/voice.ts";

describe("boughtLine", () => {
  const legs = [{ name: "short btc", spentMicros: 97_680_000n }, { name: "yes on btc dips to $47,500 by dec 31", spentMicros: 100_000_000n }];

  it("names each leg at what it put in, then what's left of the amount", () => {
    expect(boughtLine({ legs, gasMicros: 0n }, 200_000_000n))
      .toBe("filled. short btc $97.68, yes on btc dips to $47,500 by dec 31 $100. $2.32 stays in your wallet.");
  });

  it("names a first trade's gas swap with the legs, since it came out of the amount", () => {
    expect(boughtLine({ legs: [{ name: "short btc", spentMicros: 97_100_000n }, { ...legs[1]!, spentMicros: 99_000_000n }], gasMicros: 1_100_000n }, 200_000_000n))
      .toBe("filled. short btc $97.10, yes on btc dips to $47,500 by dec 31 $99, $1.10 to sol for fees. $2.80 stays in your wallet.");
  });

  it("says nothing of a leftover under a cent, and a cent when it's one", () => {
    expect(boughtLine({ legs: [{ name: "long nvda", spentMicros: 19_995_000n }], gasMicros: 0n }, 20_000_000n)).toBe("filled. long nvda $19.99.");
    expect(boughtLine({ legs: [{ name: "long nvda", spentMicros: 20_000_000n }], gasMicros: 0n }, 20_000_000n)).toBe("filled. long nvda $20.");
    expect(boughtLine({ legs: [{ name: "long nvda", spentMicros: 19_990_000n }], gasMicros: 0n }, 20_000_000n))
      .toBe("filled. long nvda $19.99. $0.01 stays in your wallet.");
  });
});

const perp = "long sol $3.90";
const event = "yes on fed cuts in december $5";

describe("basketLines", () => {
  it("says nothing when every leg went in with no swap: the 👀 says it", () => {
    expect(basketLines(0n, [{ name: perp, result: "in" }, { name: event, result: "in" }])).toEqual([]);
  });

  it("says the gas swap in one line", () => {
    expect(basketLines(1_100_000n, [{ name: perp, result: "in" }])).toEqual(["about $1.10 of that went to sol for network fees. it stays yours."]);
  });

  it("names what went in and what didn't in a partial basket", () => {
    expect(basketLines(0n, [{ name: perp, result: "in" }, { name: event, result: "not_in" }])).toEqual([
      "long sol $3.90 went in.", "yes on fed cuts in december $5 didn't go through. nothing moved on it.",
    ]);
  });

  it("keeps a placed order that hasn't filled apart from one that never filled", () => {
    expect(basketLines(0n, [{ name: perp, result: "in" }, { name: event, result: "waiting" }])).toEqual([
      "yes on fed cuts in december $5 is in, waiting to fill.",
    ]);
    expect(basketLines(0n, [{ name: perp, result: "in" }, { name: event, result: "unfilled" }])).toEqual([
      "long sol $3.90 went in.", "yes on fed cuts in december $5 didn't fill.",
    ]);
  });

  it("says a swap that landed even when nothing else did", () => {
    expect(basketLines(1_100_000n, [{ name: perp, result: "not_in" }])).toEqual([
      "didn't go through.", "about $1.10 of that went to sol for network fees. it stays yours.", "nothing else moved.",
    ]);
    expect(basketLines(0n, [{ name: perp, result: "not_in" }])).toEqual([]);
  });
});
