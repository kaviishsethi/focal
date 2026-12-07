import { describe, expect, it } from "vitest";
import { isCommand, parseCall, parseFade, parseFold, parseLookup, parseSocialCommand, commandText } from "../../src/bot/commands.ts";
import { isTabCommand, parseTabCommand, scrubLabel } from "../../src/bot/tab-commands.ts";
import type { TabCommand } from "../../src/bot/tab-commands.ts";
import { bankQuip, iouLine, myTabLine, nudgeLine, splitLine, tabLines, tabsLine, waysReadback } from "../../src/bot/tab-voice.ts";

const command = (text: string, hasReply = false) => parseTabCommand(text, { hasReply })?.command;
const words = (...names: string[]) => names.map((name) => ({ words: [name] }));

describe("tab lines", () => {
  it.each<[string, TabCommand]>([
    ["split 84 with sam maya dev", { kind: "split", amountCents: 8_400n, entries: [{ words: ["sam", "maya", "dev"] }] }],
    ["split $84 for dinner with @sam @maya @dev",
      { kind: "split", amountCents: 8_400n, label: "dinner", entries: [{ words: ["@sam", "@maya", "@dev"] }] }],
    ["split 84 with me, sam, maya", { kind: "split", amountCents: 8_400n, entries: words("me", "sam", "maya") }],
    ["split 84 with sam and maya for tacos", { kind: "split", amountCents: 8_400n, label: "tacos", entries: words("sam", "maya") }],
    ["i paid $120 for dinner with sam maya",
      { kind: "split", amountCents: 12_000n, label: "dinner", entries: [{ words: ["sam", "maya"] }] }],
    ["split 84 4 ways", { kind: "split_ways", amountCents: 8_400n, ways: 4 }],
    ["split 84 for dinner 4 ways", { kind: "split_ways", amountCents: 8_400n, ways: 4, label: "dinner" }],
    ["split 84 4 ways for dinner", { kind: "split_ways", amountCents: 8_400n, ways: 4, label: "dinner" }],
    ["split 84 for dinner: sam 30, maya 25", { kind: "split", amountCents: 8_400n, label: "dinner", entries: [
      { words: ["sam"], value: { kind: "cents", cents: 3_000n } }, { words: ["maya"], value: { kind: "cents", cents: 2_500n } },
    ] }],
    ["split 84: sam 30, maya 25, me 29", { kind: "split", amountCents: 8_400n, entries: [
      { words: ["sam"], value: { kind: "cents", cents: 3_000n } }, { words: ["maya"], value: { kind: "cents", cents: 2_500n } },
      { words: ["me"], value: { kind: "cents", cents: 2_900n } },
    ] }],
    ["split 120 with sam x2, maya, me", { kind: "split", amountCents: 12_000n, entries: [
      { words: ["sam"], value: { kind: "weight", weight: 2 } }, { words: ["maya"] }, { words: ["me"] },
    ] }],
    ["split 120: sam 50%, maya 25%, me 25%", { kind: "split", amountCents: 12_000n, entries: [
      { words: ["sam"], value: { kind: "percent", basisPoints: 5_000 } },
      { words: ["maya"], value: { kind: "percent", basisPoints: 2_500 } },
      { words: ["me"], value: { kind: "percent", basisPoints: 2_500 } },
    ] }],
    ["dev owes me $40 for gas", { kind: "iou", debtor: ["dev"], amountCents: 4_000n, label: "gas" }],
    ["@dev owes me 40", { kind: "iou", debtor: ["@dev"], amountCents: 4_000n }],
    ["tabs", { kind: "group_tabs" }],
    ["tab", { kind: "group_tabs" }],
    ["who owes what", { kind: "group_tabs" }],
    ["who owes who?", { kind: "group_tabs" }],
    ["/tab", { kind: "group_tabs" }],
    ["my tab", { kind: "my_tab" }],
    ["what do i owe", { kind: "my_tab" }],
    ["pay sam", { kind: "pay", to: ["sam"] }],
    ["pay @sam $21", { kind: "pay", to: ["@sam"], amountCents: 2_100n }],
    ["send sam $20", { kind: "send", to: ["sam"], amountCents: 2_000n }],
    ["send @sam 20 for coffee", { kind: "send", to: ["@sam"], amountCents: 2_000n, label: "coffee" }],
    ["send $20 to sam for coffee", { kind: "send", to: ["sam"], amountCents: 2_000n, label: "coffee" }],
    ["send 12.50 to @maya_k", { kind: "send", to: ["@maya_k"], amountCents: 1_250n }],
    ["send mary jane 1,200", { kind: "send", to: ["mary", "jane"], amountCents: 120_000n }],
    ["bluff, send sam 20.", { kind: "send", to: ["sam"], amountCents: 2_000n }],
    ["/tab send 20 to sam", { kind: "send", to: ["sam"], amountCents: 2_000n }],
    ["send sam 10000.01", { kind: "too_big" }],
    ["send 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU 20", { kind: "raw_address_refusal" }],
    ["send $20 to 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", { kind: "raw_address_refusal" }],
    ["paid sam 21 on venmo", { kind: "paid_claim", to: ["sam"], amountCents: 2_100n, rail: "venmo" }],
    ["paid sam", { kind: "paid_claim", to: ["sam"] }],
    ["paid sam apple cash", { kind: "paid_claim", to: ["sam"], rail: "apple cash" }],
    ["maya paid me 21", { kind: "paid_me", from: ["maya"], amountCents: 2_100n }],
    ["@maya paid me", { kind: "paid_me", from: ["@maya"] }],
    ["nudge dev", { kind: "nudge", who: ["dev"] }],
    ["nudge @mary jane", { kind: "nudge", who: ["@mary", "jane"] }],
    ["undo", { kind: "undo" }],
    ["drop it", { kind: "undo" }],
    ["confirm 3f2a1b", { kind: "confirm", id: "3f2a1b" }],
    ["tab confirm abcdef", { kind: "confirm", id: "abcdef" }],
    ["received 3f2a1b", { kind: "received", id: "3f2a1b" }],
    ["split 20000 with sam", { kind: "too_big" }],
    ["pay sam 10000.01", { kind: "too_big" }],
    ["pay 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU 21", { kind: "raw_address_refusal" }],
    ["split 84 with sam 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", { kind: "raw_address_refusal" }],
    ["split 84", { kind: "split_who", amountCents: 8_400n }],
    // The shape before the typo guard: a bill too big is refused, a big stock buy is chat (below).
    ["i paid 15000 for dinner with sam", { kind: "too_big" }],
  ])("%j", (text, expected) => {
    expect(command(text)).toEqual(expected);
  });

  it("knows when it was said to Bluff", () => {
    expect(parseTabCommand("focal, split 84 with sam")?.addressed).toBe(true);
    expect(parseTabCommand("@focal tabs")?.addressed).toBe(true);
    expect(parseTabCommand("bluff, split 84 with sam")?.addressed).toBe(true);
    expect(parseTabCommand("@bluff tabs")?.addressed).toBe(true);
    expect(parseTabCommand("/tab pay sam")?.addressed).toBe(true);
    expect(parseTabCommand("tab nudge dev")?.addressed).toBe(true);
    expect(parseTabCommand("pay sam")?.addressed).toBe(false);
  });

  it("takes only the names focal and bluff, and leaves a command addressed to any bot to its transport", () => {
    for (const text of ["@focalhelper split 40 with maya", "@focal_other tabs", "focalbot, tabs",
      "@bluffhelper split 40 with maya", "@bluff_other tabs", "bluffbot, tabs", "/tab@OtherBot tabs",
      " /tab@OtherBot split 40 with maya", "/tab@BluffBot"]) {
      expect(parseTabCommand(text)?.addressed ?? false).toBe(false);
    }
    expect(command("/tab@OtherBot split 40 with maya")).toBeUndefined();
  });

  it("takes \"not me\", \"wrong\", \"got it\", \"confirm\" and \"send it\" only as replies", () => {
    expect(command("confirm", true)).toEqual({ kind: "confirm" });
    expect(command("send it", true)).toEqual({ kind: "confirm" });
    expect(command("Send it.", true)).toEqual({ kind: "confirm" });
    for (const text of ["confirm", "send it", "bluff, send it"]) expect(command(text)).toBeUndefined();
    expect(command("not me", true)).toEqual({ kind: "dispute" });
    expect(command("wrong", true)).toEqual({ kind: "dispute" });
    expect(command("got it", true)).toEqual({ kind: "received" });
    expect(command("received", true)).toEqual({ kind: "received" });
    for (const text of ["not me", "wrong", "got it", "received"]) expect(command(text)).toBeUndefined();
  });

  it.each([
    // Market takes and stock splits
    "nvda split 3:1", "aapl split", "stock split", "split 3:1", "split the difference", "i paid $120 for nvda",
    "i paid 120 for dinner with my parents",
    // Bluff's own words
    "call 20", "fade 15", "fold", "board", "bags", "bets", "score", "receipts", "recap", "call me sam", "sol at 200",
    "@bluff nvda price", "@bluff why is sol down?", "settle", "settle it",
    // Chat that looks close
    "pay attention", "pay attention to this", "paid rent", "he paid me back", "he owes me 5", "pay my rent now",
    "received thanks", "confirm everything", "undo nothing", "tabs are open",
    "send help", "send it to me", "send it 20", "send 20 to nobody", "send 20 to the moon", "send nvda to 200",
    "send me 20", "send them 20", "send sam", "send $20", "sending it", "send it lol", "send sam 20 for 2 weeks",
    // Never amounts
    "split 1e3 with sam", "split -5 with sam", "split 0 with sam", "send sam 1e3", "send sam -5", "send sam 0",
    "send 0 to sam", "send -20 to sam", "send 2e1 to sam", "split 84.505 with sam", "split 84 1 ways",
    "split 84 13 ways", "split 120: sam 50%, maya x2", "i paid 15000 for nvda", "i paid $12,000 for nvda",
    // One line only
    "split 84\nwith sam", "split 84 with sam\n", "tabs\r\n", "send sam\n20", "send 20\nto sam",
  ])("%j isn't", (text) => {
    expect(parseTabCommand(text, { hasReply: true })?.command).toBeUndefined();
  });

  it("stays clear of the other commands, which leave tab lines to the loop", () => {
    expect(isCommand("split 84 with sam maya")).toBe(false);
    expect(isTabCommand("split 84 with sam maya")).toBe(true);
    expect(isTabCommand("bluff, tabs")).toBe(true);
    expect(isTabCommand("not me", { hasReply: true })).toBe(true);
    expect(isTabCommand("i paid $120 for nvda")).toBe(false);
    for (const text of ["tabs", "split 84 with sam", "pay sam 21", "nudge dev", "dev owes me 40", "send sam 20", "send 20 to sam"]) {
      const said = commandText(text);
      expect([parseCall(said), parseFade(said), parseFold(said), parseSocialCommand(said), parseLookup(said)]).toEqual(
        [undefined, undefined, undefined, undefined, undefined]);
    }
  });

  it("scrubs a label down to letters, 24 at most, so it can't read as money", () => {
    expect(scrubLabel("dinner @ joe's $50 2nite")).toBe("dinner joes nite");
    expect(scrubLabel("a really long label that keeps going on")).toBe("a really long label that");
    expect(scrubLabel("$$$ 123")).toBeUndefined();
    expect(command("split 84 for dinner 2nite with sam")).toEqual(
      { kind: "split", amountCents: 8_400n, label: "dinner nite", entries: [{ words: ["sam"] }] });
    // A second amount in the label: it isn't read at all.
    expect(command("split 84 for dinner $90 with sam")).toBeUndefined();
  });
});

describe("tab voice", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  const day = 24 * 3_600_000;
  const all = [
    splitLine(8_400n, "dinner", "sam", [{ name: "maya", cents: 2_100n }, { name: "dev", cents: 2_100n }, { name: "jo", cents: 2_100n }], 0n),
    splitLine(10_000n, undefined, "sam", [{ name: "maya", cents: 3_333n }, { name: "dev", cents: 3_333n }], 1n),
    splitLine(8_400n, "dinner", "sam", [{ name: "maya", cents: 2_500n }, { name: "dev", cents: 3_000n }], 0n),
    waysReadback(8_400n, undefined, 4, "sam", ["sam", "maya", "dev", "jo"], 2_100n, 0n),
    iouLine("dev", "sam", 4_000n, "gas"),
    bankQuip("sam", 3),
    tabsLine([{ from: "maya", to: "sam", amountCents: 2_100n, since: now - day }, { from: "dev", to: "sam", amountCents: 6_100n, since: now - 9 * day }], now),
    tabsLine([], now),
    myTabLine("maya", [], [], now),
    nudgeLine("dev", "sam", 6_100n, now - day, now),
    nudgeLine("dev", "sam", 6_100n, now - 5 * day, now, { asset: "NVDA", amountUsd: 20, dayLabel: "tuesday" }),
    nudgeLine("dev", "sam", 6_100n, now - 5 * day, now),
    nudgeLine("dev", "sam", 6_100n, now - 9 * day, now),
    tabLines.claim("maya", "sam", 2_100n, "venmo"),
    tabLines.settled("maya", "sam", 0n),
    tabLines.settled("maya", "sam", 1_100n),
    tabLines.payReadback("maya", "sam", 2_100n),
    tabLines.payReadback("maya", "sam", 2_000n, "coffee"),
    tabLines.demoReadback("maya", "sam", 2_100n, "3f2a1b"),
    tabLines.demoReadback("maya", "sam", 2_000n, "3f2a1b", "coffee"),
    tabLines.paidOnChain("maya", "sam", 2_100n, 0n),
    tabLines.paidOnChain("maya", "sam", 1_000n, 1_100n),
    tabLines.finalizing("maya", "sam", 2_100n),
    tabLines.finalizedOnChain("maya", "sam", 2_100n, "tab", undefined, 0n),
    tabLines.finalizedOnChain("maya", "sam", 2_000n, "send", "coffee", 0n),
    tabLines.sent("maya", "sam", 2_000n, "coffee", true),
    tabLines.sent("maya", "sam", 2_000n, undefined, false),
    tabLines.payeeNoWallet("sam", false),
    tabLines.payeeNoWallet("sam", true),
    tabLines.overLimit(50_000n),
    tabLines.overOwed("maya", 2_100n),
    tabLines.overTotal(9_000n, 8_400n),
    tabLines.ambiguous("maya", ["maya …1234", "maya …5678"]),
    tabLines.payeePaused("sam"),
    tabLines.notEnoughSol,
    tabLines.relayFailed(false),
    tabLines.relayFailed(true),
  ];

  it("reads the copy deck exactly", () => {
    expect(all).toEqual([
      "$84 for dinner. sam paid. maya, dev, jo $21 each.",
      "$100. sam paid. maya, dev $33.33 each. the extra cent's on sam.",
      "$84 for dinner. sam paid. maya $25, dev $30.",
      "$84, 4 ways: sam, maya, dev, jo. $21 each. sam, 👍 if that's right.",
      "dev owes sam $40. for gas.",
      "sam's paid the last three bills.",
      "tabs\nmaya owes sam $21\ndev owes sam $61, 9 days",
      "nobody owes anybody.",
      "maya. you're square.",
      "dev. $61 to sam. no rush.",
      "dev. $61 to sam, 5 days now. say pay sam to settle from your focal wallet.",
      "dev. $61 to sam, 5 days now.",
      "dev. $61 to sam, 9 days and still open.",
      "maya says $21 to sam, on venmo. sam, 👍 if it landed.",
      "maya's square with sam.",
      "maya's down to $11 with sam.",
      "maya, $21 to sam from your focal wallet. 👍 to send.",
      "maya, $20 to sam for coffee from your focal wallet. 👍 to send.",
      "paper mode. no real money moves.\nmaya, $21 to sam. 👍 or say confirm 3f2a1b to send.",
      "paper mode. no real money moves.\nmaya, $20 to sam for coffee. 👍 or say confirm 3f2a1b to send.",
      "paid. $21 usdc, maya to sam, on chain. maya's square with sam.",
      "paid. $10 usdc, maya to sam, on chain. maya's down to $11 with sam.",
      "sent. $21 usdc, maya to sam. waiting on solana to finalize.",
      "paid. $21 usdc, maya to sam, on chain. maya's square with sam.",
      "sent. $20 usdc, maya to sam, on chain. for coffee.",
      "sent. $20 usdc, maya to sam, on chain. for coffee.",
      "sent. $20, maya to sam.",
      "sam's got no focal wallet yet. pay sam off-app, then say paid sam.",
      "sam's got no focal wallet yet. tell sam to set up first.",
      "that's over the $500 single-send limit.",
      "that's more than maya owes. it's $21.",
      "that's $90 on an $84 bill.",
      "which maya? maya …1234 or maya …5678.",
      "sam's focal wallet is paused. they need to unpause it first.",
      "not enough sol in your focal wallet for the recipient account.",
      "solana didn't confirm that one. check tabs before you pay again.",
      "solana didn't confirm that one. check before you try again.",
    ]);
    expect(tabLines.overTotal(12_000n, 11_000n)).toBe("that's $120 on a $110 bill.");
  });

  it("keeps a demo readback whole where the /demo chat drops its \"paper mode.\" lines", () => {
    // The same filter as web/src/screens/Demo.tsx's cleanMessageText.
    const shown = (text: string) => text.split("\n").filter((line) => !/^paper mode\./i.test(line.trim())).join("\n").trim();
    expect(shown(tabLines.demoReadback("maya", "sam", 2_100n, "3f2a1b"))).toBe("maya, $21 to sam. 👍 or say confirm 3f2a1b to send.");
    expect(shown(tabLines.demoReadback("maya", "sam", 2_000n, "3f2a1b", "coffee")))
      .toBe("maya, $20 to sam for coffee. 👍 or say confirm 3f2a1b to send.");
  });

  it("keeps Bluff's voice: lowercase, no exclamation marks, no bullets, one emoji at most", () => {
    const every = [
      tabLines.waysMismatch(8_400n), tabLines.alreadyNudged("dev"), tabLines.square("dev"), tabLines.claim("maya", "sam", 2_100n),
      tabLines.liveOff("sam", false), tabLines.liveOff("sam", true), tabLines.tabChanged("sam"),
      ...Object.values(tabLines.walletSetup),
      tabLines.owesNothing("maya", "you"), tabLines.youOweNothing("sam"), tabLines.dropped(8_400n, "dinner"), tabLines.onlyPayer("sam"),
      tabLines.disputed("maya", "sam"), tabLines.unknownName("kev"), tabLines.percentOff(9_000),
      myTabLine("maya", [{ from: "maya", to: "sam", amountCents: 2_100n, since: now - 4 * day }], [], now),
    ];
    expect(every.slice(0, 2)).toEqual(["who's in? say split 84 with and the names.", "already nudged dev today."]);
    expect(every.at(-1)).toBe("maya. you owe sam $21, 4 days.");
    const lines = [...all, ...every, ...(Object.values(tabLines) as unknown[]).filter((line): line is string => typeof line === "string")];
    for (const line of lines) {
      expect(line).not.toMatch(/!/);
      expect(line).not.toMatch(/^\s*[-*•]\s/m);
      expect(line.replace(/[$\d.,…]/g, "")).toBe(line.replace(/[$\d.,…]/g, "").toLowerCase());
      expect([...line.matchAll(/\p{Extended_Pictographic}/gu)].length).toBeLessThanOrEqual(1);
    }
  });
});
