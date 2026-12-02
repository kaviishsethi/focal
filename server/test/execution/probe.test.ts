// T2 (live-test.ts) sends these to Privy; here they're only built.
import { getBase64Encoder, getTransactionDecoder } from "@solana/kit";
import { expect, it } from "vitest";
import { policyProbes } from "../../src/execution/bin/probe.ts";
import { TAKER } from "./fakes.ts";

it("gives each separately confirmed probe its own message, from the named probe wallet only", () => {
  const probes = policyProbes(TAKER, "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", 150n);
  expect(probes).toHaveLength(2);
  const messages = probes.map((p) => Buffer.from(getTransactionDecoder().decode(getBase64Encoder().encode(p.transaction)).messageBytes).toString("hex"));
  expect(new Set(messages).size).toBe(2);
  expect(probes.map((p) => p.withCaip2)).toEqual([false, true]);
  for (const probe of probes) {
    expect(probe.prompt).toContain(TAKER);
    expect(Object.keys(getTransactionDecoder().decode(getBase64Encoder().encode(probe.transaction)).signatures)).toEqual([TAKER]);
  }
});
