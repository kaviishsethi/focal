import { setImmediate as turn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type { EventLeg } from "../../src/basket/index.ts";
import { BotStorage } from "../../src/bot/storage.ts";
import { splitShares } from "../../src/execution/live.ts";
import { LiveExecutor } from "../../src/execution/run.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { replay, replayAddress } from "../../src/imessage/replay.ts";
import { SplitStorage } from "../../src/split/index.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { createSigner } from "../../src/wallets/sign.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import { fakeChain, fakeJupiter, fakePhoenix, fakeQuotes, fakeSwap, landedAs } from "../execution/fakes.ts";
import { fakePrivy } from "../wallets/helpers.ts";

const demo = fileURLToPath(new URL("../fixtures/imessage/demo/", import.meta.url));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-12-02T00:59:00Z"));
});

afterEach(() => vi.useRealTimers());

describe("imessage:replay", () => {
  it("rehearses the demo on messages.dev payloads: a take, a card, calls by text, reply and 👍, then a bill split, a 👍 readback and a 👍 to pay", async () => {
    const printed: string[] = [];
    await replay(demo, async (at) => {
      if (at > Date.now()) await vi.advanceTimersByTimeAsync(at - Date.now());
    }, (line) => printed.push(line.replace(/reference=\w+/, "reference=<random>")));
    expect(printed).toEqual([
      "+0:00  sam: lol jensen's cooking again, i'm not selling",
      "+0:20  …0102: he says that every quarter",
      "+1:30  bluff: you keep saying that",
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
      "+2:40  bluff reacts 👍 ↳ \"call\"",
      "+2:41  bluff ↳ \"call\": paper mode. no real money moves.",
      "+2:55  …0102: call me maya",
      "+2:55  bluff reacts 👍 ↳ \"call me maya\"",
      "+3:05  maya ↳ \"lol jensen's cooking aga…\": call 10",
      "+3:05  bluff reacts 👍 ↳ \"call 10\"",
      "+3:06  bluff ↳ \"call 10\": paper mode. no real money moves.",
      "+3:20  …0103 reacts 👍 ↳ \"lol jensen's cooking aga…\"",
      "+3:21  bluff ↳ \"lol jensen's cooking aga…\": one link, once. then it's all in here.",
      "             paper mode. no real money moves.",
      "+3:22  bluff: https://bluff.example/setup",
      "+4:00  …0103: call me dev",
      "+4:00  bluff reacts 👍 ↳ \"call me dev\"",
      "+4:10  …0104: call me jo",
      "+4:10  bluff reacts 👍 ↳ \"call me jo\"",
      "+4:20  jo reacts 👍 ↳ \"lol jensen's cooking aga…\"",
      "+4:20  bluff reacts 👍 ↳ \"lol jensen's cooking aga…\"",
      "+4:21  bluff ↳ \"lol jensen's cooking aga…\": paper mode. no real money moves.",
      "+5:00  sam: dinner was $184, split 4 with maya, dev and jo",
      "+5:01  bluff ↳ \"dinner was $184, split 4…\": $184. sam paid. sam, maya, dev, jo. $46 each. sam, 👍 if that's right.",
      "+5:30  sam reacts 👍 ↳ \"$184. sam paid. sam, may…\"",
      "+5:31  bluff ↳ \"dinner was $184, split 4…\": maya, you're $46 to sam. 👍 to pay.",
      "+5:32  bluff ↳ \"dinner was $184, split 4…\": dev, you're $46 to sam. tap to pay.",
      `+5:33  bluff: solana:${replayAddress("+14155550101")}?amount=46&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&reference=<random>`
        + "&label=Bluff&message=bill%20split",
      "+5:34  bluff ↳ \"dinner was $184, split 4…\": jo, you're $46 to sam. 👍 to pay.",
      "+6:00  maya reacts 👍 ↳ \"maya, you're $46 to sam.…\"",
      "+6:00  bluff reacts 👍 ↳ \"maya, you're $46 to sam.…\"",
      "+6:01  bluff ↳ \"dinner was $184, split 4…\": paper mode. no real money moves.",
    ]);
  });
});

describe("imessage:replay with the live executor", () => {
  it("takes maya's recorded 👍 to pay to the live executor, which signs her $46 once and marks it paid", async () => {
    const maya = "+14155550102";
    const privy = fakePrivy();
    const chain = fakeChain();
    privy.signAndSendTransaction.mockImplementation(async (_wallet, input) => {
      const hash = `sig-${privy.signAndSendTransaction.mock.calls.length}`;
      chain.state.transactions.set(hash, landedAs((input as { transaction: string }).transaction));
      return { hash };
    });
    let live: LiveExecutor | undefined;
    let markPaid: MockInstance<SplitStorage["markPaid"]> | undefined;
    const printed: string[] = [];
    await replay(demo, async (at) => {
      // Deriving token accounts is real async work: give the event loop real turns as the clock moves.
      while (Date.now() < at) {
        await turn();
        await vi.advanceTimersByTimeAsync(Math.min(1_000, at - Date.now()));
      }
    }, (line) => printed.push(line), (db) => {
      const wallets = new WalletStorage(db);
      const splits = new SplitStorage(db);
      markPaid = vi.spyOn(splits, "markPaid");
      const storage = new BotStorage(db);
      live = new LiveExecutor({
        db, wallets, execution: new ExecutionStorage(db), shares: splitShares(splits, new ChatIdentities(db)),
        basket: (offerId) => storage.basket(offerId),
        signer: createSigner({ storage: wallets, privy: privy.sdk, authorizationKey: "test-key", logger: { warn: () => {} } }),
        chain: chain.chain, phoenix: fakePhoenix(), jupiter: fakeJupiter(replayAddress(maya), () => ({}) as EventLeg).jupiter,
        swap: fakeSwap, quotes: fakeQuotes, findSent: async () => null, actionReceipt: async () => ({ status: "pending", signatures: [] }),
        logger: { info: () => {}, warn: () => {} },
      });
      vi.spyOn(live, "callBasket");
      vi.spyOn(live, "payShare");
      return live;
    });
    // The calls reached it too; what they came to is the execution tests' business.
    expect(live!.callBasket).toHaveBeenCalledTimes(3);
    expect(live!.payShare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ handle: maya, amountMicros: 46_000_000n, resumed: false }));
    const shareSends = privy.signAndSendTransaction.mock.calls.filter(([wallet]) => wallet === `replay-${maya}`);
    expect(shareSends).toHaveLength(1);
    // Paid with its landing, and said the way a live share is: 👀 (a 👍 tapback on iMessage) on her 👍, no paper line.
    expect(markPaid).toHaveBeenCalledOnce();
    expect(markPaid!.mock.results[0]).toEqual({ type: "return", value: undefined });
    expect(printed.at(-1)).toMatch(/^\+6:\d\d  bluff reacts 👍 ↳ "maya, you're \$46 to sam\.…"$/);
    expect(printed).not.toContain("             paper mode. no real money moves.");
  });
});
