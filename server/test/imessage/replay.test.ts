import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replay } from "../../src/imessage/replay.ts";

const demo = fileURLToPath(new URL("../fixtures/imessage/demo/", import.meta.url));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-12-02T00:59:00Z"));
});

afterEach(() => vi.useRealTimers());

describe("imessage:replay", () => {
  it("rehearses the demo on messages.dev payloads: a take, a card, calls by text and reply, and a 👍 asked how much", async () => {
    const printed: string[] = [];
    await replay(demo, async (at) => {
      if (at > Date.now()) await vi.advanceTimersByTimeAsync(at - Date.now());
    }, (line) => printed.push(line));
    expect(printed).toEqual([
      "+0:00  sam: lol jensen's cooking again, i'm not selling",
      "+0:20  …0102: he says that every quarter",
      "+1:30  bluff: priced that on solana if anyone wants in.",
      "+1:31  bluff: long nvda and a yes. card's below.",
      "+1:32  bluff ↳ \"lol jensen's cooking aga…\": lol jensen's cooking again, i'm not selling",
      "             bullish NVDA · a few weeks · medium",
      "             long NVDA perp · $156.72",
      "             yes 47¢ · NVDA hits $176 by dec 31",
      "             min $5.16",
      "             at $20: right +$7.06 · flat -$5 · max loss $19.89",
      "             test prices from dec 2",
      "             paper mode. no real money moves.",
      "             call 20 · drop event",
      "+2:30  …0102: lmao call it sam",
      "+2:40  sam: call 20",
      "+2:40  bluff reacts 👍 ↳ \"call 20\"",
      "+2:41  bluff ↳ \"call 20\": filled. long nvda $14.89, yes on nvda hits $176 by dec 31 $5. $0.11 stays in your wallet.",
      "             paper mode. no real money moves.",
      "+2:55  …0102: call me maya",
      "+2:55  bluff reacts 👍 ↳ \"call me maya\"",
      "+3:05  maya ↳ \"lol jensen's cooking aga…\": call 10",
      "+3:05  bluff reacts 👍 ↳ \"call 10\"",
      "+3:06  bluff ↳ \"call 10\": filled. long nvda $4.92, yes on nvda hits $176 by dec 31 $5. $0.08 stays in your wallet.",
      "             paper mode. no real money moves.",
      "+3:20  …0103 reacts 👍 ↳ \"lol jensen's cooking aga…\"",
      "+3:21  bluff ↳ \"lol jensen's cooking aga…\": one link, once. then it's all in here.",
      "             paper mode. no real money moves.",
      "+3:22  bluff: https://bluff.example/setup",
      "+4:00  …0103: call me dev",
      "+4:00  bluff reacts 👍 ↳ \"call me dev\"",
      "+4:10  …0104: call me jo",
      "+4:10  bluff reacts 👍 ↳ \"call me jo\"",
      "+4:20  jo reacts 👍 ↳ \"lol jensen's cooking aga…\"",
      "+4:21  bluff ↳ \"lol jensen's cooking aga…\": how much? say call 20. min $5.16.",
      "             paper mode. no real money moves.",
      "+4:30  jo ↳ \"lol jensen's cooking aga…\": call 20",
      "+4:30  bluff reacts 👍 ↳ \"call 20\"",
      "+4:31  bluff ↳ \"call 20\": filled. long nvda $14.89, yes on nvda hits $176 by dec 31 $5. $0.11 stays in your wallet.",
      "             paper mode. no real money moves.",
    ]);
  });
});
