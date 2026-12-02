// Watching a landing: what counts as landed, and what alone proves a transaction can't land.
import { describe, expect, it } from "vitest";
import { awaitLanding, provenNotLanded } from "../../src/execution/chain.ts";
import { FAILED, FAILED_FINAL, fakeChain, LANDED, NONE, PROCESSED } from "./fakes.ts";

function watch(chain: ReturnType<typeof fakeChain>, lastValidBlockHeight?: bigint) {
  let clock = 0;
  return awaitLanding(chain.chain, "sig", {
    lastValidBlockHeight, timeoutMs: 10_000, pollMs: 2_000, now: () => clock, sleep: async (ms) => { clock += ms; },
  });
}

describe("awaitLanding", () => {
  it("lands on a confirmed status with no error", async () => {
    const chain = fakeChain();
    expect(await watch(chain)).toBe("landed");
  });

  it("never takes a processed status for a landing, nor its absence", async () => {
    const chain = fakeChain();
    chain.state.defaultStatus = PROCESSED;
    chain.state.height = 1_000n;
    expect(await watch(chain, 150n)).toBe("unknown");
  });

  it("waits through RPC errors: an error is never absence", async () => {
    const chain = fakeChain();
    chain.state.down = true;
    chain.state.height = 1_000n;
    expect(await watch(chain, 150n)).toBe("unknown");
  });

  it("takes a failure as final only at finalized", async () => {
    const chain = fakeChain();
    chain.state.defaultStatus = FAILED;
    expect(await watch(chain)).toBe("unknown");
    chain.state.defaultStatus = FAILED_FINAL;
    expect(await watch(chain)).toBe("failed");
  });

  it("calls a transaction expired only when its own height is behind the finalized height, with no status at all", async () => {
    const chain = fakeChain();
    chain.state.defaultStatus = NONE;
    chain.state.height = 151n;
    chain.state.finalized = 150n;
    expect(await watch(chain, 150n)).toBe("unknown");
    chain.state.finalized = 151n;
    expect(await watch(chain, 150n)).toBe("expired");
    // A sponsored send's blockhash isn't its own, so no height is given and it never expires.
    expect(await watch(chain)).toBe("unknown");
  });

  it("rereads the status after the height, so a landing in between isn't taken for expiry", async () => {
    const chain = fakeChain();
    chain.state.finalized = 151n;
    let reads = 0;
    chain.chain.signatureStatus = async () => (reads++ === 0 ? NONE : LANDED);
    expect(await provenNotLanded(chain.chain, "sig", 150n)).toBeNull();
  });
});
