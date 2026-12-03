// "i'll pay ... for <name>": the speaker volunteers to pay a named member if the condition holds.
import { describe, expect, it } from "vitest";
import { parseWager } from "../../src/loser-pays/index.ts";
import type { WagerContext } from "../../src/loser-pays/index.ts";

const now = Date.parse("2026-12-02T15:00:00Z"); // a wednesday
const context: WagerContext = {
  catalog: {
    instruments: [{ symbol: "BTC", name: "Bitcoin", assetClass: "crypto" }],
    perps: [{ symbol: "BTC", marketStatus: "active", baseLotsDecimals: 4, tickSize: 1, takerFee: 0n, isolatedOnly: false, mark: 65_000_000_000n }],
  },
  members: new Map([["caleb", { handle: "caleb", name: "Caleb" }], ["farah", { handle: "farah", name: "Farah" }]]),
  proposerHandle: "caleb",
  now,
};

describe("parseWager with the speaker volunteering", () => {
  it("reads \"i will pay ... for farah\" as caleb paying farah if btc is under 60k", () => {
    const parsed = parseWager("if btc is under 60k by friday, i will pay the $45 sushi bill for farah", context);
    expect(parsed).toMatchObject({ proposal: {
      condition: { kind: "price_target", symbol: "BTC", test: "below", target: 60_000_000_000n },
      amount: 45_000_000n, opponentHandle: "farah", ifTrueLoserHandle: "caleb", ifFalseLoserHandle: "farah",
    } });
    const named = parseWager("if btc is under 60k friday, farah buys the sushi bill $45", context);
    expect("proposal" in parsed && "proposal" in named && parsed.proposal.deadline).toBe("proposal" in named && named.proposal.deadline);
  });

  it("takes i'll and a day said after the name", () => {
    expect(parseWager("if btc is under 60k, i'll cover dinner $45 for farah friday", context)).toMatchObject({ proposal: {
      opponentHandle: "farah", ifTrueLoserHandle: "caleb", ifFalseLoserHandle: "farah", description: "dinner",
    } });
  });

  it("still refuses a self line that names nobody, or names the speaker", () => {
    expect(parseWager("if btc is under 60k by friday, i will pay $45", context)).toEqual({ refusal: "self" });
    expect(parseWager("if btc is under 60k by friday, i will pay $45 for caleb", context)).toEqual({ refusal: "self" });
  });
});
