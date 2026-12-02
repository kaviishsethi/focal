import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replay } from "../../src/imessage/replay.ts";

const demo = fileURLToPath(new URL("../fixtures/linq/demo/", import.meta.url));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-12-02T00:59:00Z"));
});

afterEach(() => vi.useRealTimers());

describe("linq:replay", () => {
  it("rehearses the demo: a take, a card, a call, and a tail", async () => {
    const printed: string[] = [];
    await replay(demo, async (at) => {
      if (at > Date.now()) await vi.advanceTimersByTimeAsync(at - Date.now());
    }, (line) => printed.push(line));
    expect(printed).toEqual([
      "+0:00  sam: lol jensen's cooking again, i'm not selling",
      "+0:20  …0102: he says that every quarter",
      "+1:30  bluff: never put a dollar on it",
      "+1:31  bluff: $4.92 long nvda. card's below. call?",
      "+1:32  bluff ↳ \"lol jensen's cooking aga…\": lol jensen's cooking again, i'm not selling",
      "             bullish NVDA · a few weeks · medium",
      "             long NVDA perp · $4.92",
      "             max loss $4.92",
      "             test prices from dec 2",
      "             paper mode. no real money moves.",
      "             call?",
      "+2:30  …0102: lmao call it sam",
      "+2:40  sam: call",
      "+2:40  bluff reacts 👀 ↳ \"call\"",
      "+2:41  bluff ↳ \"call\": paper mode. no real money moves.",
      "+2:55  …0102: call me maya",
      "+2:55  bluff reacts 👍 ↳ \"call me maya\"",
      "+3:05  maya ↳ \"lol jensen's cooking aga…\": call 10",
      "+3:05  bluff reacts 👀 ↳ \"call 10\"",
      "+3:06  bluff ↳ \"call 10\": paper mode. no real money moves.",
      "+3:20  …0103 reacts 👍 ↳ \"lol jensen's cooking aga…\"",
      "+3:21  bluff ↳ \"lol jensen's cooking aga…\": one link, once. then it's all in here.",
      "             paper mode. no real money moves.",
      "+3:22  bluff: https://bluff.example/setup",
    ]);
  });
});
