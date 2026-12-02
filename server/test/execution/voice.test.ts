import { describe, expect, it } from "vitest";
import { basketLines } from "../../src/bot/voice.ts";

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
