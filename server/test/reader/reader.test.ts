import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readerConfig } from "../../src/reader/config.ts";
import { examples, newYorkDate, renderInput, renderMessages, toPromptMessages } from "../../src/reader/prompt.ts";
import { beliefId, readBeliefs, readWindow, toBeliefs } from "../../src/reader/reader.ts";
import type { BeliefClient } from "../../src/reader/reader.ts";
import type { ChatWindow, ModelBelief } from "../../src/reader/types.ts";
import { loadWindows, now } from "./windows.ts";

// An event belief's id key: its normalised, sorted topic set.
const eventKey = (...topics: string[]) => `event:${JSON.stringify(topics)}`;

const window: ChatWindow = {
  groupId: "group-1",
  messages: [
    { messageId: "10", memberId: "sam", memberName: "sam", text: "lol jensen's cooking again, i'm not selling", at: now - 60_000 },
    { messageId: "11", memberId: "maya", memberName: "maya", text: "he says that every quarter", at: now, replyTo: "10" },
    { messageId: "12", memberId: "sam", memberName: "sam", text: "lowkey think sol pumps this week", at: now },
  ],
};

const read: ModelBelief = {
  kind: "price",
  memberId: "sam",
  quoteMessageId: "10",
  threadMessageIds: ["11"],
  quote: "jensen's cooking again",
  subject: "NVIDIA",
  ticker: "NVDA",
  assetClass: "equity",
  direction: "up",
  claim: null,
  stance: null,
  topics: [],
  horizon: "weeks",
  confidence: "medium",
  tell: null,
};

const eventRead: ModelBelief = {
  ...read,
  kind: "event",
  quoteMessageId: "12",
  threadMessageIds: [],
  quote: "lowkey think sol pumps this week",
  subject: null,
  ticker: null,
  assetClass: null,
  direction: null,
  claim: "Solana's network upgrade ships this week",
  stance: "yes",
  topics: ["Solana", "upgrade"],
};

function validate(...beliefs: unknown[]) {
  return toBeliefs({ beliefs }, window);
}

function reasons(...beliefs: unknown[]) {
  return validate(...beliefs).drops.map((drop) => drop.reason);
}

function clientReturning(response: unknown) {
  const create = vi.fn(async () => response);
  return { client: { responses: { create } } as unknown as BeliefClient, create };
}

const recorded = JSON.parse(readFileSync(new URL("recorded-response.json", import.meta.url), "utf8"));

describe("validation", () => {
  it("keeps a belief whose quote is an exact substring of the member's listed message", () => {
    const { beliefs, drops } = validate(read);
    expect(drops).toEqual([]);
    expect(beliefs).toEqual([{
      id: beliefId("group-1", "10", "NVIDIA", "up"),
      groupId: "group-1",
      memberId: "sam",
      messageIds: ["10", "11"],
      quote: "jensen's cooking again",
      kind: "price",
      subject: "NVIDIA",
      ticker: "NVDA",
      assetClass: "equity",
      direction: "up",
      horizon: "weeks",
      confidence: "medium",
      tell: null,
      at: now - 60_000,
    }]);
  });

  it("drops quotes that are not exact, never repairing them", () => {
    expect(reasons(
      { ...read, quote: "Jensen's cooking again" },
      { ...read, quote: "jensen’s cooking again" },
      { ...read, quote: "jensen is cooking again" },
      { ...read, quote: "i'm not selling he says that every quarter" },
      { ...read, quote: "lol jensen's cooking again, i'm not selling " },
    )).toEqual(Array(5).fill("quote_not_in_message"));
  });

  it("drops quotes from another member's message or a message outside the window", () => {
    expect(reasons({ ...read, quoteMessageId: "11", quote: "he says that every quarter" })).toEqual(["wrong_member"]);
    expect(reasons({ ...read, memberId: "maya" })).toEqual(["wrong_member"]);
    expect(reasons({ ...read, quoteMessageId: "99" })).toEqual(["unknown_message"]);
    expect(reasons({ ...read, threadMessageIds: ["11", "98"] })).toEqual(["unknown_message"]);
    expect(reasons({ ...read, memberId: "dev" })).toEqual(["unknown_member"]);
  });

  it("drops a tell that is not an exact substring of the quote", () => {
    const hedged = { ...read, quoteMessageId: "12", quote: "lowkey think sol pumps this week", subject: "Solana", horizon: "week" };
    expect(validate({ ...hedged, tell: "lowkey" }).beliefs[0]?.tell).toBe("lowkey");
    expect(reasons({ ...hedged, tell: "Lowkey" }, { ...hedged, tell: "nfa" })).toEqual(["tell_not_in_quote", "tell_not_in_quote"]);
    expect(reasons({ ...hedged, quote: "think sol pumps this week", tell: "lowkey" })).toEqual(["tell_not_in_quote"]);
  });

  it("drops empty quotes, subjects, tickers and tells, which would otherwise match anything", () => {
    expect(reasons(
      { ...read, quote: "" }, { ...read, quote: " " }, { ...read, subject: "" }, { ...read, tell: "" },
      { ...read, ticker: " " },
    )).toEqual(Array(5).fill("empty_field"));
  });

  it("keeps an event belief with its claim, stance and topics, ignoring price fields", () => {
    const { beliefs, drops } = validate({ ...eventRead, subject: "Solana", direction: "up" });
    expect(drops).toEqual([]);
    expect(beliefs).toEqual([{
      id: beliefId("group-1", "12", eventKey("solana", "upgrade"), "yes"),
      groupId: "group-1", memberId: "sam", messageIds: ["12"], quote: "lowkey think sol pumps this week",
      kind: "event", claim: "Solana's network upgrade ships this week", stance: "yes", topics: ["Solana", "upgrade"],
      horizon: "weeks", confidence: "medium", tell: null, at: now,
    }]);
  });

  it("drops an event belief without a claim, stance or topics, or with more than six topics", () => {
    expect(reasons(
      { ...eventRead, claim: null }, { ...eventRead, stance: null }, { ...read, direction: null }, { ...read, assetClass: null },
    )).toEqual(Array(4).fill("malformed"));
    expect(reasons({ ...eventRead, claim: " " }, { ...eventRead, topics: [] }, { ...eventRead, topics: ["Solana", ""] }))
      .toEqual(Array(3).fill("empty_field"));
    expect(reasons({ ...eventRead, topics: ["a", "b", "c", "d", "e", "f", "g"] })).toEqual(["too_many_topics"]);
    expect(validate({ ...eventRead, topics: ["a", "b", "c", "d", "e", "f"] }).drops).toEqual([]);
  });

  it("keeps a price view and an event view from the same message", () => {
    const both = validate(read, { ...eventRead, quoteMessageId: "10", quote: "jensen's cooking again" });
    expect(both.beliefs.map((belief) => belief.kind)).toEqual(["price", "event"]);
    // The same normalised topic set, in any order and casing, is the same take re-worded.
    expect(reasons(eventRead, { ...eventRead, claim: "Something else happens", topics: ["upgrade", "SOLANA!"] }))
      .toEqual(["duplicate"]);
  });

  it("keeps distinct event takes in one message apart, keyed on their whole topic set", () => {
    const text = "OpenAI IPOs and the Fed cuts in December";
    const take = { ...eventRead, quoteMessageId: "20", quote: text, horizon: "weeks" };
    const { beliefs, drops } = toBeliefs({ beliefs: [
      { ...take, claim: "OpenAI IPOs in December", topics: ["OpenAI", "IPO", "December"] },
      { ...take, claim: "The Fed cuts rates in December", topics: ["Fed", "rate cut", "December"] },
    ] }, { groupId: "group-1", messages: [{ messageId: "20", memberId: "sam", memberName: "sam", text, at: now }] });
    expect(drops).toEqual([]);
    expect(beliefs.map((belief) => belief.id)).toEqual([
      beliefId("group-1", "20", eventKey("december", "ipo", "openai"), "yes"),
      beliefId("group-1", "20", eventKey("december", "fed", "ratecut"), "yes"),
    ]);
  });

  it("keeps two event takes sharing a first topic apart", () => {
    const text = "The Fed cuts in December, and the Fed resumes QE next year";
    const take = { ...eventRead, quoteMessageId: "21", quote: text, horizon: "months" };
    const { beliefs, drops } = toBeliefs({ beliefs: [
      { ...take, claim: "The Fed cuts rates in December", topics: ["Fed", "rate cut", "December"] },
      { ...take, claim: "The Fed resumes QE next year", topics: ["Fed", "QE", "next year"] },
    ] }, { groupId: "group-1", messages: [{ messageId: "21", memberId: "sam", memberName: "sam", text, at: now }] });
    expect(drops).toEqual([]);
    expect(beliefs.map((belief) => belief.kind === "event" && belief.claim))
      .toEqual(["The Fed cuts rates in December", "The Fed resumes QE next year"]);
    expect(new Set(beliefs.map((belief) => belief.id)).size).toBe(2);
  });

  it("drops invalid enums and missing fields but keeps the valid beliefs beside them", () => {
    const { beliefs, drops } = validate(
      { ...read, horizon: "tomorrow" },
      { ...read, direction: "sideways" },
      { ...read, confidence: "very high" },
      { ...read, tell: undefined },
      "not a belief",
      read,
    );
    expect(drops.map((drop) => drop.reason)).toEqual(Array(5).fill("malformed"));
    expect(beliefs).toHaveLength(1);
  });

  it("drops a repeat of the same belief", () => {
    expect(reasons(read, { ...read, subject: " nvidia " })).toEqual(["duplicate"]);
  });

  it("keeps the quoted message first and lists each thread message once", () => {
    expect(validate({ ...read, threadMessageIds: ["11", "10", "11"] }).beliefs[0]?.messageIds).toEqual(["10", "11"]);
  });

  it("logs drop reasons and ids only, never chat text", () => {
    const { drops } = validate({ ...read, quote: "jensen is cooking" }, { ...read, quoteMessageId: "jensen's cooking" });
    expect(drops).toEqual([
      { index: 0, reason: "quote_not_in_message", messageId: "10" },
      { index: 1, reason: "unknown_message" },
    ]);
  });

  it("throws when the whole output has the wrong shape", () => {
    expect(() => toBeliefs({ beliefs: "none" }, window)).toThrow("wrong shape");
    expect(() => toBeliefs(null, window)).toThrow("wrong shape");
  });
});

describe("belief ids", () => {
  it("are deterministic over group, quoted message, subject and direction", () => {
    const id = beliefId("group-1", "10", "NVIDIA", "up");
    expect(beliefId("group-1", "10", " nvidia ", "up")).toBe(id);
    expect(new Set([
      id,
      beliefId("group-2", "10", "NVIDIA", "up"),
      beliefId("group-1", "11", "NVIDIA", "up"),
      beliefId("group-1", "10", "Tesla", "up"),
      beliefId("group-1", "10", "NVIDIA", "down"),
    ]).size).toBe(5);
  });

  it("key known assets on their symbol, so a ticker and a name give the same id", () => {
    expect(beliefId("group-1", "10", "NVIDIA", "up")).toBe(beliefId("group-1", "10", "nvda", "up"));
  });

  it("do not change when the same window is read again", () => {
    expect(validate({ ...read, horizon: "unspecified", confidence: "high" }).beliefs[0]?.id)
      .toBe(validate(read).beliefs[0]?.id);
  });
});

describe("reading a window", () => {
  afterEach(() => vi.restoreAllMocks());
  const demo = loadWindows().find((labelled) => labelled.id === "demo-jensen");
  if (!demo) throw new Error("demo-jensen is missing from windows.json");

  it("parses a recorded model response into beliefs", async () => {
    const { client } = clientReturning(recorded);
    const reading = await readWindow(demo.window, now, { client });
    expect(reading.drops).toEqual([]);
    expect(reading.usage?.input_tokens).toBeGreaterThan(0);
    expect(reading.beliefs).toEqual([{
      id: beliefId(demo.window.groupId, "1", "NVIDIA", "up"),
      groupId: demo.window.groupId,
      memberId: "1001",
      messageIds: ["1", "2"],
      quote: "lol jensen's cooking again, i'm not selling",
      kind: "price",
      subject: "NVIDIA",
      ticker: "NVDA",
      assetClass: "equity",
      direction: "up",
      horizon: "weeks",
      confidence: "medium",
      tell: null,
      at: now - 60_000,
    }]);
  });

  it("asks for strict schema output, low effort and no storage", async () => {
    const { client, create } = clientReturning(recorded);
    await readWindow(demo.window, now, { client });
    const [body, options] = create.mock.calls[0] as unknown as [Record<string, any>, Record<string, unknown>];
    expect(body).toMatchObject({
      model: readerConfig.model,
      reasoning: { effort: "low" },
      store: false,
      text: { format: { type: "json_schema", strict: true } },
      input: renderInput(toPromptMessages(demo.window.messages, now), "2026-12-02"),
    });
    expect(options).toEqual({ timeout: readerConfig.timeoutMs });
    expect(newYorkDate(Date.parse("2026-12-02T04:59:59Z"))).toBe("2026-12-01");
  });

  it("makes no call for an empty window", async () => {
    const { client, create } = clientReturning(recorded);
    expect(await readBeliefs({ groupId: "group-1", messages: [] }, now, { client })).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it("throws on an incomplete, refused or unparseable response instead of returning no beliefs", async () => {
    const incomplete = { ...recorded, status: "incomplete", incomplete_details: { reason: "max_output_tokens" } };
    await expect(readWindow(demo.window, now, clientReturning(incomplete))).rejects.toThrow("max_output_tokens");
    const refusal = { ...recorded, output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }] };
    await expect(readWindow(demo.window, now, clientReturning(refusal))).rejects.toThrow("refused");
    await expect(readWindow(demo.window, now, clientReturning({ ...recorded, output_text: "{\"beliefs\": [" })))
      .rejects.toThrow("invalid JSON");
  });

  it("logs dropped beliefs without chat text", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const wrongQuote = JSON.stringify({ beliefs: [{ ...read, memberId: "1001", quoteMessageId: "1", threadMessageIds: [], quote: "jensen cooks" }] });
    expect(await readBeliefs(demo.window, now, clientReturning({ ...recorded, output_text: wrongQuote }))).toEqual([]);
    expect(warn).toHaveBeenCalledWith("belief dropped", {
      groupId: demo.window.groupId, index: 0, reason: "quote_not_in_message", messageId: "1",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/jensen cooks|cooking again/);
  });
});

describe("prompt examples", () => {
  const windows = new Map(loadWindows().map((labelled) => [labelled.id, labelled]));

  it.each(examples.map((example) => [example.windowId, example] as const))(
    "%s comes from the training half and matches its labels",
    (windowId, example) => {
      const labelled = windows.get(windowId);
      expect(labelled?.split).toBe("train");
      if (!labelled) return;
      expect(renderMessages(example.messages)).toBe(renderMessages(toPromptMessages(labelled.window.messages, now)));
      expect(example.beliefs.map(({ kind, memberId, quoteMessageId, ticker, assetClass, direction, stance, ...rest }) => ({
        kind, memberId, messageId: quoteMessageId, horizon: rest.horizon, confidence: rest.confidence, tell: rest.tell,
        ...kind === "price" ? { ticker, assetClass, direction } : { stance },
      }))).toEqual(labelled.expected.map((expected) => ({
        kind: expected.kind, memberId: expected.memberId, messageId: expected.messageId, horizon: expected.horizon,
        confidence: expected.confidence, tell: expected.tell,
        ...expected.kind === "price"
          ? { ticker: expected.ticker, assetClass: expected.assetClass, direction: expected.direction }
          : { stance: expected.stance },
      })));
      for (const belief of example.beliefs) expect(toBeliefs({ beliefs: [belief] }, labelled.window).drops).toEqual([]);
    },
  );
});
