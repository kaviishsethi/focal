import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { MICRO_PER_CENT } from "../../src/basket/config.ts";
import { numberTokens } from "../../src/split/amount.ts";
import { splitConfig } from "../../src/split/config.ts";
import { examples, readSplitIntent, renderInput, toIntent } from "../../src/split/intent.ts";
import type { SplitClient } from "../../src/split/model.ts";
import { readReceipt, toReceipt } from "../../src/split/receipt.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import type { ModelIntent, ModelReceipt, Split } from "../../src/split/types.ts";
import { intentFields, loadIntents } from "./intents.ts";
import { receipts, renderReceipt, truth } from "./receipts.ts";

const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * MICRO_PER_CENT;

function clientReturning(output: unknown, overrides: Record<string, unknown> = {}) {
  const create = vi.fn(async () => ({
    status: "completed", output: [], output_text: JSON.stringify(output), usage: null, incomplete_details: null, ...overrides,
  }));
  return { client: { responses: { create } } as unknown as SplitClient, create };
}

describe("receipt validation", () => {
  const thai = truth(receipts.find((receipt) => receipt.id === "thai") ?? receipts[0]!);

  it.each(receipts.map((receipt) => [receipt.id, receipt] as const))(
    "a perfect read of %s gives the labelled outcome",
    (_id, receipt) => {
      const result = toReceipt(truth(receipt));
      expect("receipt" in result).toBe(receipt.expect !== "reject");
    },
  );

  it("keeps a receipt that adds up, summing every tax and fee line", () => {
    const harbor = toReceipt(truth(receipts.find((receipt) => receipt.id === "harbor") ?? receipts[0]!));
    expect(harbor).toEqual({
      receipt: {
        merchant: "Harbor Grill",
        items: [
          { label: "Clam Chowder", quantity: 1, amount: usd(9) }, { label: "Fish Tacos", quantity: 1, amount: usd(18) },
          { label: "IPA", quantity: 2, amount: usd(16) }, { label: "Key Lime Pie", quantity: 1, amount: usd(8.5) },
        ],
        subtotal: usd(51.5), tax: usd(3.74), tip: usd(5), fees: usd(9.27), total: usd(69.51),
      },
    });
  });

  it("allows a cent in all between the items and the subtotal, and a cent on the total, and no more", () => {
    // The items add up to 50.50.
    expect(toReceipt({ ...thai, subtotal: "50.51", total: "65.09" })).toHaveProperty("receipt");
    expect(toReceipt({ ...thai, subtotal: "50.52", total: "65.10" })).toEqual({ rejection: "items_off_subtotal" });
    expect(toReceipt({ ...thai, total: "65.09" })).toHaveProperty("receipt");
    expect(toReceipt({ ...thai, total: "65.10" })).toEqual({ rejection: "parts_off_total" });
  });

  it("rejects 11 lines of $0.10 under a printed $0.99 subtotal, which a cent per line would let through", () => {
    const items = Array.from({ length: 11 }, (_, index) => ({ label: `Mint ${index + 1}`, quantity: 1, amount: "0.10" }));
    expect(toReceipt({ ...thai, items, subtotal: "0.99", tax: [], tip: null, fees: [], total: "0.99" })).toEqual({ rejection: "items_off_subtotal" });
    expect(toReceipt({ ...thai, items, subtotal: "1.10", tax: [], tip: null, fees: [], total: "1.10" })).toHaveProperty("receipt");
  });

  it("rejects a receipt whose implied parts go negative: a 1¢ item, $0 subtotal, $1 tax, 99¢ total", () => {
    // Each sum is within its cent, but the items' part of the bill would be 99¢ − $1 = −1¢.
    const items = [{ label: "Mint", quantity: 1, amount: "0.01" }];
    expect(toReceipt({ ...thai, items, subtotal: "0.00", tax: ["1.00"], tip: null, fees: [], total: "0.99" })).toEqual({ rejection: "bad_amount" });
    expect(toReceipt({ ...thai, items, subtotal: "0.01", tax: ["1.00"], tip: null, fees: [], total: "1.01" })).toHaveProperty("receipt");
  });

  it("rejects a receipt over the $10,000 limit", () => {
    const items = [{ label: "Wine", quantity: 1, amount: "10000.01" }];
    expect(toReceipt({ ...thai, items, subtotal: "10000.01", tax: [], tip: null, fees: [], total: "10000.01" })).toEqual({ rejection: "over_limit" });
  });

  it("keeps the printed total as the bill, never a repaired one", () => {
    const result = toReceipt({ ...thai, total: "65.09" });
    expect("receipt" in result && result.receipt.total).toBe(usd(65.09));
  });

  it("rejects what it can't trust, with the reason", () => {
    const cases: [Partial<ModelReceipt>, string][] = [
      [{ legible: false }, "unreadable"],
      [{ currency: "EUR" }, "not_usd"],
      [{ currency: null }, "not_usd"],
      [{ items: [] }, "no_items"],
      [{ total: null }, "no_total"],
      [{ items: [{ label: "Pad Thai", quantity: 1, amount: "-16.00" }] }, "bad_amount"],
      [{ items: [{ label: "Pad Thai", quantity: 1, amount: "16.005" }] }, "bad_amount"],
      [{ items: [{ label: "Pad Thai", quantity: 0, amount: "16.00" }] }, "bad_amount"],
      [{ tax: ["4,48"] }, "bad_amount"],
      [{ items: [{ label: " ", quantity: 1, amount: "16.00" }] }, "unreadable"],
      [{ items: [{ label: "Water", quantity: 1, amount: "0.00" }], subtotal: "0.00", tax: [], tip: null, total: "0.00" }, "no_items"],
    ];
    for (const [change, reason] of cases) expect(toReceipt({ ...thai, ...change })).toEqual({ rejection: reason });
  });

  it("throws when the output has the wrong shape", () => {
    expect(() => toReceipt({ ...thai, items: "none" })).toThrow("wrong shape");
  });
});

describe("reading a receipt", () => {
  it("sends the image with a strict schema, high detail and no storage", async () => {
    const receipt = receipts[0]!;
    const { client, create } = clientReturning(truth(receipt));
    const image = renderReceipt(receipt);
    const reading = await readReceipt({ data: image, mimeType: "image/png" }, { client });
    expect(reading).toHaveProperty("receipt.total", usd(24.77));
    const [body, options] = create.mock.calls[0] as unknown as [Record<string, any>, Record<string, unknown>];
    expect(body).toMatchObject({
      model: splitConfig.model, store: false, reasoning: { effort: "low" },
      text: { format: { type: "json_schema", strict: true } },
    });
    expect(body.input[0].content[0]).toEqual({ type: "input_image", detail: "high", image_url: `data:image/png;base64,${image.toString("base64")}` });
    expect(options).toEqual({ timeout: splitConfig.timeoutMs });
  });

  it("throws on an incomplete, refused or unparseable response instead of returning no receipt", async () => {
    const image = { data: new Uint8Array([1]), mimeType: "image/png" as const };
    const output = truth(receipts[0]!);
    await expect(readReceipt(image, clientReturning(output, { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } })))
      .rejects.toThrow("max_output_tokens");
    await expect(readReceipt(image, clientReturning(output, { output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }] })))
      .rejects.toThrow("refused");
    await expect(readReceipt(image, clientReturning(output, { output_text: "{" }))).rejects.toThrow("invalid JSON");
  });

  it("renders the same receipt to the same bytes", () => {
    const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    expect(hash(renderReceipt(receipts[1]!))).toBe(hash(renderReceipt(receipts[1]!)));
  });
});

describe("intent validation", () => {
  const all = loadIntents();
  const labelled = new Map(all.map((entry) => [entry.id, entry]));
  const get = (id: string) => {
    const entry = labelled.get(id);
    if (!entry) throw new Error(`${id} is missing`);
    return entry;
  };
  const roster = get("count-not-tip").names;
  const blank: Omit<ModelIntent, "kind"> = {
    messageIds: [], total: null, count: null, memberIds: [], names: [], removeMemberIds: [], claims: [],
    tipPercent: null, tipAmount: null, closeSeats: false,
  };
  // priya: "i paid $80 for dinner, split 4"
  const countNotTip = get("count-not-tip");
  const start: ModelIntent = { ...blank, kind: "start", messageIds: ["1"], total: "$80", count: "4" };
  const read = (intent: Partial<ModelIntent>, entry = countNotTip, split: Split | null = entry.openSplit ?? null) =>
    toIntent({ intent: { ...start, ...intent } }, entry.window, split ?? undefined, entry.names);
  // One message from `from` in group "g", read as `intent`.
  const say = (text: string, from: string, intent: Partial<ModelIntent>, split?: Split) => {
    const window: ChatWindow = { groupId: "g", messages: [{ messageId: "1", memberId: from, memberName: roster.get(from) ?? "", text, at: 0 }] };
    return toIntent({ intent: { ...start, ...intent } }, window, split, roster);
  };

  it.each(all.map((entry) => [entry.id, entry] as const))("a correct read of %s gives its labelled outcome", (_id, entry) => {
    const result = toIntent({ intent: entry.read }, entry.window, entry.openSplit, entry.names);
    if ("rejection" in entry.outcome) {
      expect(result).toEqual(entry.outcome);
      return;
    }
    if (!("intent" in result)) throw new Error(`rejected: ${result.rejection}`);
    expect(result.intent.kind).toBe(entry.outcome.intent.kind);
    expect(intentFields(result.intent)).toEqual(intentFields(entry.outcome.intent));
  });

  it("keeps a start whose payer and numbers are in the message", () => {
    expect(read({})).toEqual({
      intent: { kind: "start", messageIds: ["1"], sourceMessageId: "1", payerId: "1007", memberIds: [], names: [], count: 4, total: usd(80), tip: null },
    });
  });

  it("marks a start whose words leave someone out, so a bare count never seats the recent speakers", () => {
    expect(say("dinner was $80, split 4", "1007", {})).not.toHaveProperty("intent.leftOut");
    for (const text of ["dinner was $80, split 4 without jo", "dinner was $80, split 4, jo's out", "dinner was $80, split 4, kai didn't come",
      "dinner was $80, split 4 except kai"]) {
      expect(say(text, "1007", {}), text).toHaveProperty("intent.leftOut", true);
    }
  });

  describe("the payer is whoever posted the amount; a message saying someone else paid starts nothing", () => {
    it("makes the author of the amount's message the payer", () => {
      // sam: "dinner was $184, split 4". Nobody said who paid, so it is sam, who will confirm the readback.
      expect(read({ messageIds: ["2"], total: "$184" }, get("even-count"))).toHaveProperty("intent.payerId", "1001");
      // sam: "i paid $184, split with maya". Maya is only in it.
      expect(read({ messageIds: ["2"], total: "$184", count: null, memberIds: ["1002"] }, get("payer-misread"))).toHaveProperty("intent.payerId", "1001");
      for (const text of ["i got it, $50 split 2", "venmo me, $50 split 2", "$50 split 2", "i just paid $50, split 2", "paid $50, split 2",
        "$50 paid by me, split 2", "sam paid $50, split 2"]) {
        expect(say(text, "1001", { total: "$50", count: "2" }), text).toHaveProperty("intent.payerId", "1001");
      }
    });

    it("asks the member the message says paid, in any clause, and never makes them the payer", () => {
      for (const text of ["sam paid $57.80 for groceries, split 3 ways", "sam got it, $57.80 split 3 ways", "sam covered it. $57.80, split 3 ways",
        "$57.80 paid by sam, split 3 ways", "sam picked up groceries; $57.80, split 3 ways"]) {
        expect(say(text, "1003", { total: "$57.80", count: "3" }), text).toEqual({ rejection: "other_payer", paidBy: "1001" });
      }
      expect(say("maya paid for parking. split the $184 dinner with sam", "1001", { total: "$184", count: null }))
        .toEqual({ rejection: "other_payer", paidBy: "1002" });
      expect(say("i paid $50 and maya paid, split 2", "1001", { total: "$50", count: "2" })).toEqual({ rejection: "other_payer", paidBy: "1002" });
    });

    it("asks whoever paid when the name isn't exactly one member", () => {
      for (const text of ["zed paid, $50 split 2", "he paid, $50 split 2", "samuel paid, $50 split 2", "$50 paid by, split 2"]) {
        expect(say(text, "1002", { total: "$50", count: "2" }), text).toEqual({ rejection: "other_payer", paidBy: null });
      }
      expect(say("sam paid and dev covered tip, $50 split 2", "1002", { total: "$50", count: "2" })).toEqual({ rejection: "other_payer", paidBy: null });
    });

    it("matches whole names: maya is not Maya2", () => {
      const window = (text: string): ChatWindow => ({ groupId: "g", messages: [{ messageId: "1", memberId: "1001", memberName: "sam", text, at: 0 }] });
      const names = new Map([["1001", "Sam"], ["1002", "Maya2"]]);
      const asStart = { ...start, total: "$184", count: null, memberIds: ["1001"] };
      expect(toIntent({ intent: asStart }, window("maya paid $184, split with sam"), undefined, names)).toEqual({ rejection: "other_payer", paidBy: null });
      expect(toIntent({ intent: asStart }, window("maya2 paid $184, split with sam"), undefined, names)).toEqual({ rejection: "other_payer", paidBy: "1002" });
      expect(toIntent({ intent: { ...start, total: "$184", count: null, memberIds: ["1002"] } },
        window("i paid $184, split with maya"), undefined, names)).toEqual({ rejection: "member_not_named" });
    });

    it("reads \"on me\" and \"my treat\" as no split at all", () => {
      for (const text of ["dinner's on me, $90 split nothing", "my treat, split nothing. $90"]) {
        expect(say(text, "1001", { total: "$90" }), text).toEqual({ intent: { kind: "none" } });
      }
    });

    it("needs every member in the split named", () => {
      const misread = get("payer-misread");
      expect(read({ messageIds: ["2"], total: "$184", count: null, memberIds: ["1002", "1003"] }, misread))
        .toEqual({ rejection: "member_not_named" });
    });
  });

  describe("numbers keep their meaning", () => {
    const i = (text: string, intent: Partial<ModelIntent>) => say(text, "1001", { count: null, ...intent });

    it("rejects any message with a negative, foreign or multiplied amount, however the total was read", () => {
      for (const [text, totals] of [
        ["i paid -$184, split with maya", ["-$184", "$184", "184"]],
        ["i paid \u2212 $184, split with maya", ["\u2212 $184", "$184", "184"]],
        ["i paid \u2212$184, split with maya", ["\u2212$184", "$184"]],
        ["i paid ($184), split with maya", ["($184)", "$184"]],
        ["i paid €184, split with maya", ["€184", "184"]],
        ["i paid 184 CAD, split with maya", ["184 CAD", "184"]],
        ["i paid 184 NZD, split with maya", ["184 NZD", "184"]],
        ["i paid $2k, split with maya", ["$2k", "2k", "$2", "2"]],
      ] as const) {
        for (const total of totals) expect(i(text, { total, memberIds: ["1002"] }), `${text} / ${total}`).toEqual({ rejection: "bad_amount" });
      }
    });

    it("rejects a percent, or an amount not as written, read as a total", () => {
      for (const [text, totals] of [
        ["i paid, split with maya. it was 184%", ["184%", "184"]],
        ["i paid, bill 184 %, split with maya", ["184 %", "184"]],
        ["i paid $184.50, split with maya", ["$184", "184", "184.5"]],
      ] as const) {
        for (const total of totals) expect(i(text, { total, memberIds: ["1002"] }), `${text} / ${total}`).toEqual({ rejection: "amount_not_in_message" });
      }
    });

    it("needs every number the message says, in the field its role gives it", () => {
      // The count is said: leaving it out is a rejection, not a two-way split.
      expect(i("i paid $184, split 4 with maya", { total: "$184", memberIds: ["1002"] })).toEqual({ rejection: "number_omitted" });
      expect(i("i paid $184, split 4 with maya", { total: "$184", count: "4", memberIds: ["1002"] })).toHaveProperty("intent.count", 4);
      // The bill and the tip can't swap.
      const tipped = "i paid $184 with a $20 tip, split with maya";
      expect(i(tipped, { total: "$20", tipAmount: "$184", memberIds: ["1002"] })).toEqual({ rejection: "amount_not_in_message" });
      expect(i(tipped, { total: "$184", memberIds: ["1002"] })).toEqual({ rejection: "number_omitted" });
      expect(i(tipped, { total: null, tipAmount: "$20", memberIds: ["1002"] })).toEqual({ rejection: "number_omitted" });
      expect(i(tipped, { total: "$184", tipAmount: "$20", memberIds: ["1002"] })).toMatchObject({ intent: { total: usd(184), tip: { amount: usd(20) } } });
      expect(i("i paid $80, split 4, add 20%", { total: "$80", count: "4" })).toEqual({ rejection: "number_omitted" });
      // Two amounts that could be the bill: Bluff asks which.
      expect(i("i paid $184, or was it $194, split with maya", { total: "$184", memberIds: ["1002"] })).toEqual({ rejection: "ambiguous_amount" });
      expect(i("i paid, split 4 or 5 ways", { total: null, count: "4" })).toEqual({ rejection: "ambiguous_amount" });
    });

    it("rejects \"split 4\" read as a 4% tip, and \"$4\" read as a 4-way split", () => {
      expect(i("i paid $80, split 4", { total: "$80", count: "4", tipPercent: "4" })).toEqual({ rejection: "amount_not_in_message" });
      expect(i("i paid $80, split 4", { total: "$80", count: "4" })).toHaveProperty("intent.count", 4);
      expect(i("i paid $4 a coffee, $12 split with maya", { total: "$12", count: "4", memberIds: ["1002"] })).toEqual({ rejection: "ambiguous_amount" });
      expect(i("i paid for the $4 coffee, split with maya", { total: null, count: "4", memberIds: ["1002"] })).toEqual({ rejection: "number_omitted" });
      expect(i("i paid, split 4, add 20%", { total: null, count: "20", tipPercent: "20" })).toEqual({ rejection: "amount_not_in_message" });
    });

    it("never picks up an old $184 from a newest \"nice, thanks\"", () => {
      const stale = get("stale-amount");
      const old: Partial<ModelIntent> = { total: "$184", count: "4" };
      expect(read({ ...old, messageIds: ["1", "3"] }, stale)).toEqual({ rejection: "no_action" });
      expect(read({ ...old, messageIds: ["1"] }, stale)).toEqual({ rejection: "not_newest" });
      // Even replying to the request, "nice, thanks" asks for nothing.
      expect(read({ ...old, messageIds: ["1", "2"] }, get("thanks-reply"))).toEqual({ rejection: "no_action" });
    });

    it("needs the ask itself, unnegated, and an amount that isn't negated or hypothetical", () => {
      expect(i("i paid $184 but do not split it with maya", { total: "$184", memberIds: ["1002"] })).toEqual({ rejection: "negated" });
      for (const text of ["don't split the $184 with maya", "never split $184 with maya", "if i paid $184, split with maya"]) {
        expect(i(text, { total: "$184", memberIds: ["1002"] }), text).toEqual({ rejection: "negated" });
      }
      expect(i("no worries, split $184 with maya", { total: "$184", memberIds: ["1002"] })).toHaveProperty("intent.total", usd(184));
      expect(i("i paid $184 for dinner", { total: "$184" })).toEqual({ rejection: "no_action" });
      expect(i("brunch came to $96. split four ways", { total: "$96", count: "four" })).toHaveProperty("intent.total", usd(96));
      expect(i("brunch came to $96, split four ways", { total: "$96", count: "four" })).toHaveProperty("intent.total", usd(96));
      // With the amount free to sit in another sentence, its own sentence still has to mean it.
      expect(i("if we get it it'd be like $300. split 4", { total: "$300", count: "4" })).toEqual({ rejection: "negated" });
      expect(i("i didn't pay $184. split 4", { total: "$184", count: "4" })).toEqual({ rejection: "negated" });
    });

    it("takes amounts only from the newest message, the one it replies to, and the same author's one just before", () => {
      const window: ChatWindow = { groupId: "g", messages: [
        { messageId: "1", memberId: "1002", memberName: "maya", text: "dinner was $90", at: 0 },
        { messageId: "2", memberId: "1001", memberName: "sam", text: "i paid. split with maya", at: 1 },
      ] };
      const intent = { ...start, messageIds: ["1", "2"], total: "$90", count: null, memberIds: ["1002"] };
      expect(toIntent({ intent }, window, undefined, roster)).toEqual({ rejection: "amount_not_in_message" });
      // Replying to maya's message, the amount is hers, and so is the payment: sam saying "i paid" is asked to say the
      // amount himself.
      const replying = { ...window, messages: [window.messages[0]!, { ...window.messages[1]!, replyTo: "1" }] };
      expect(toIntent({ intent }, replying, undefined, roster)).toEqual({ rejection: "other_payer", paidBy: "1001" });
      const asking = { ...replying, messages: [window.messages[0]!, { ...window.messages[1]!, replyTo: "1", text: "split it with me" }] };
      expect(toIntent({ intent: { ...intent, memberIds: ["1001"] } }, asking, undefined, roster))
        .toMatchObject({ intent: { total: usd(90), payerId: "1002", sourceMessageId: "1", memberIds: ["1001"] } });
    });

    it("rejects a bill over $10,000, a $40 trillion one included", () => {
      expect(i("i paid $40,000,000,000,000, split 4", { total: "$40,000,000,000,000", count: "4" })).toEqual({ rejection: "over_limit" });
      expect(i("i paid $10,000.01, split 4", { total: "$10,000.01", count: "4" })).toEqual({ rejection: "over_limit" });
      expect(i("i paid $9,000, split 4, add 20%", { total: "$9,000", count: "4", tipPercent: "20" })).toEqual({ rejection: "over_limit" });
      expect(i("i paid $10,000, split 4", { total: "$10,000", count: "4" })).toHaveProperty("intent.total", usd(10_000));
    });

    it("rejects members, messages and counts that aren't there", () => {
      expect(read({ memberIds: ["9999"] })).toEqual({ rejection: "unknown_member" });
      expect(read({ messageIds: ["9"] })).toEqual({ rejection: "unknown_message" });
      expect(read({ messageIds: [] })).toEqual({ rejection: "unknown_message" });
      expect(read({ count: "four" })).toEqual({ rejection: "amount_not_in_message" });
      expect(read({ names: ["jo"] })).toEqual({ rejection: "member_not_named" });
      expect(i("i paid $80, split 1 way", { total: "$80", count: "1" })).toEqual({ rejection: "bad_count" });
    });
  });

  describe("claims match the claimant's words", () => {
    const claim = (claims: ModelIntent["claims"]): Partial<ModelIntent> => ({ kind: "claim", total: null, count: null, claims });

    it("rejects an item the message doesn't name: \"i had water\" can't claim the ribeye steak", () => {
      expect(read({ ...claim([{ itemId: "1", memberIds: ["1003"] }]) }, get("claim-not-on-bill"))).toEqual({ rejection: "item_not_named" });
      expect(read({ ...claim([{ itemId: "6", memberIds: ["1002"] }]), messageIds: ["2"] }, get("same-claim"))).toEqual({ rejection: "item_not_named" });
    });

    it("rejects a word two different items share, so Bluff asks which", () => {
      expect(read({ ...claim([{ itemId: "1", memberIds: ["1003"] }]) }, get("claim-ambiguous"))).toEqual({ rejection: "ambiguous_item" });
    });

    it("tells items with the same label apart only by the place the message says", () => {
      const sushi = { ...get("claim-two-items").openSplit!, groupId: "g" }; // miso soups are items 4 and 5
      const had = (text: string, itemIds: string[]) => say(text, "1003", claim(itemIds.map((itemId) => ({ itemId, memberIds: ["1003"] }))), sushi);
      // Units of one line are interchangeable: "a miso soup" takes the first unclaimed one, whichever the model named.
      expect(had("i had the salmon roll and a miso soup", ["1", "4"])).toHaveProperty("intent.claims", [
        { itemId: "1", memberIds: ["1003"] }, { itemId: "4", memberIds: ["1003"] },
      ]);
      expect(had("i had a miso soup", ["5"])).toHaveProperty("intent.claims", [{ itemId: "4", memberIds: ["1003"] }]);
      expect(had("i had the salmon roll and the second miso soup", ["1", "5"])).toHaveProperty("intent.kind", "claim");
      expect(had("i had the 2nd miso soup", ["5"])).toHaveProperty("intent.kind", "claim");
      expect(had("i had the second miso soup", ["4"])).toEqual({ rejection: "ambiguous_item" });
      expect(had("i had the first and second miso soup", ["4", "5"])).toHaveProperty("intent.kind", "claim");
      expect(had("i had the sake", ["6", "6"])).toEqual({ rejection: "malformed" });
      // The reviewer's case: "the first beer" can't claim both beers.
      const taqueria = { ...get("first-beer").openSplit!, groupId: "g" }; // beers are items 3 and 4; sam has the second
      const first = (itemIds: string[]) => say("i had the first beer", "1002", claim(itemIds.map((itemId) => ({ itemId, memberIds: ["1002"] }))), taqueria);
      expect(first(["4", "3"])).toEqual({ rejection: "ambiguous_item" });
      expect(first(["3"])).toHaveProperty("intent.claims", [{ itemId: "3", memberIds: ["1002"] }]);
    });

    it("rejects a negated claim", () => {
      const sushi = { ...get("claim-two-items").openSplit!, groupId: "g" };
      for (const text of ["i did not have the salmon roll", "i didn't have the salmon roll", "never had the salmon roll", "no salmon roll for me"]) {
        expect(say(text, "1002", claim([{ itemId: "1", memberIds: ["1002"] }]), sushi), text).toEqual({ rejection: "negated" });
      }
      expect(say("i had the salmon roll, not the tuna", "1002", claim([{ itemId: "1", memberIds: ["1002"] }]), sushi)).toHaveProperty("intent.kind", "claim");
    });

    it("rejects a claimant who isn't the speaker in the first person or named", () => {
      expect(read({ ...claim([{ itemId: "1", memberIds: ["1002"] }]) }, get("claim-two-items"))).toEqual({ rejection: "member_not_named" });
      expect(read({ ...claim([{ itemId: "2", memberIds: ["1003", "1002"] }]), messageIds: ["2"] }, get("claim-shared"))).toHaveProperty("intent.kind", "claim");
    });

    it("rejects a claim from another group's chat", () => {
      expect(read({ ...claim([{ itemId: "6", memberIds: ["1005"] }]) }, get("claim-other-group"))).toEqual({ rejection: "wrong_group" });
    });

    it("needs an open split and real items on it", () => {
      const claimShared = get("claim-shared");
      const shared = claim([{ itemId: "2", memberIds: ["1003", "1002"] }]);
      expect(read({ ...shared, messageIds: ["2"], claims: [{ itemId: "9", memberIds: ["1003"] }] }, claimShared)).toEqual({ rejection: "unknown_item" });
      expect(read({ ...shared, messageIds: ["2"], claims: [{ itemId: "2", memberIds: [] }] }, claimShared)).toEqual({ rejection: "unknown_member" });
      expect(read({ ...shared, messageIds: ["2"], claims: [] }, claimShared)).toEqual({ rejection: "nothing_to_do" });
      expect(read({ ...shared, messageIds: ["2"] }, claimShared, null)).toEqual({ rejection: "no_open_split" });
    });
  });

  it("validates tips against the newest message", () => {
    const tip = get("tip-percent"); // sam: "add 20% for the tip"
    const asTip: Partial<ModelIntent> = { kind: "tip", messageIds: ["1"], total: null, count: null };
    expect(read({ ...asTip, tipPercent: "20" }, tip)).toEqual({ intent: { kind: "tip", messageIds: ["1"], revision: 1, tip: { bps: 2_000n } } });
    expect(read({ ...asTip, tipPercent: "20", tipAmount: "20" }, tip)).toEqual({ rejection: "malformed" });
    expect(read({ ...asTip, tipPercent: "2" }, tip)).toEqual({ rejection: "amount_not_in_message" });
    expect(read({ ...asTip, tipAmount: "20" }, tip)).toEqual({ rejection: "amount_not_in_message" });
    expect(read(asTip, tip)).toEqual({ rejection: "nothing_to_do" });
    expect(read({ ...asTip, tipAmount: "30" }, get("tip-amount"))).toEqual({ rejection: "amount_not_in_message" });
    const thai = tip.openSplit!;
    expect(say("20%", "1001", { ...asTip, tipPercent: "20" }, { ...thai, groupId: "g" })).toEqual({ rejection: "no_action" });
    // A percent is a tip only when it is said as one.
    expect(say("add 20% more time", "1001", { ...asTip, tipPercent: "20" }, { ...thai, groupId: "g" })).toEqual({ rejection: "amount_not_in_message" });
    expect(say("don't add a tip, 20% is too much", "1001", { ...asTip, tipPercent: "20" }, { ...thai, groupId: "g" })).toEqual({ rejection: "negated" });
    expect(say("tip $30", "1001", { ...asTip, tipAmount: "$30" }, { ...thai, groupId: "g" })).toHaveProperty("intent.tip", { amount: usd(30) });
    expect(say("add $30", "1001", { ...asTip, tipAmount: "$30" }, { ...thai, groupId: "g" })).toEqual({ rejection: "number_omitted" });
  });

  it("validates corrections against the newest message and the split's source", () => {
    const fix = get("correction-total"); // sam: "wait it was $194 not 184"
    const asFix: Partial<ModelIntent> = { kind: "correction", messageIds: ["1"], count: null };
    expect(read({ ...asFix, total: "$194" }, fix)).toHaveProperty("intent.total", usd(194));
    expect(read({ ...asFix, total: "184" }, fix)).toEqual({ rejection: "amount_not_in_message" });
    expect(read({ ...asFix, total: null, removeMemberIds: ["1008"] }, fix)).toEqual({ rejection: "unknown_member" });
    expect(read({ ...asFix, total: null }, fix)).toEqual({ rejection: "number_omitted" });
    expect(read({ ...asFix, total: null, removeMemberIds: ["1003"] }, get("correction-remove"))).toEqual({ rejection: "member_not_named" });
    expect(read({ ...asFix, total: null, removeMemberIds: ["1005"] }, get("correction-self-remove"))).toHaveProperty("intent.remove", ["1005"]);
    // A receipt's total is what was printed: restating it is rejected, so Bluff asks for a new photo or a chat split.
    const sushi = get("claim-two-items").openSplit!;
    expect(say("wait it was $40", "1002", { ...asFix, total: "$40" }, { ...sushi, groupId: "g" })).toEqual({ rejection: "receipt_total" });
  });

  it("needs a correction to say it is one: an unrelated amount, or a name with no change, corrects nothing", () => {
    const thai = { ...get("tip-percent").openSplit!, groupId: "g" }; // sam, maya, dev, jo; $184
    const fix = (text: string, from: string, fields: Partial<ModelIntent>) =>
      say(text, from, { kind: "correction", count: null, total: null, ...fields }, thai);
    // The reviewer's jacket.
    expect(fix("the jacket was $300, maya likes it", "1001", { total: "$300" })).toEqual({ rejection: "no_action" });
    expect(fix("actually it was $194", "1001", { total: "$194" })).toHaveProperty("intent.total", usd(194));
    expect(fix("kai was there too", "1001", { memberIds: ["1006"] })).toHaveProperty("intent.add", ["1006"]);
    expect(fix("kai wasn't there", "1001", { memberIds: ["1006"] })).toEqual({ rejection: "member_not_named" });
    expect(fix("jo was there too", "1001", { removeMemberIds: ["1004"] })).toEqual({ rejection: "member_not_named" });
    expect(fix("jo wasn't there", "1001", { removeMemberIds: ["1004"] })).toHaveProperty("intent.remove", ["1004"]);
    expect(fix("if jo wasn't there it'd be cheaper", "1001", { removeMemberIds: ["1004"] })).toEqual({ rejection: "member_not_named" });
  });

  it("closes the open seats only on \"it was just us\" or \"that's everyone\"", () => {
    const pizza = { ...get("just-us").openSplit!, groupId: "g" }; // sam and maya, two open seats
    const close = (text: string) => say(text, "1002", { kind: "correction", count: null, total: null, closeSeats: true }, pizza);
    expect(close("it was just us")).toEqual({
      intent: { kind: "correction", messageIds: ["1"], revision: 1, add: [], remove: [], total: null, close: true },
    });
    expect(close("that's everyone")).toHaveProperty("intent.close", true);
    expect(close("there were more of us")).toEqual({ rejection: "no_action" });
    expect(close("it wasn't just us")).toEqual({ rejection: "negated" });
  });

  it("records the revision it was read against, so an older read can't be applied to a newer split", () => {
    const thai = { ...get("tip-percent").openSplit!, groupId: "g", revision: 4 };
    expect(say("add 20% tip", "1001", { kind: "tip", total: null, count: null, tipPercent: "20" }, thai))
      .toHaveProperty("intent.revision", 4);
  });

  it("passes none through", () => {
    expect(read({ kind: "none", messageIds: [] })).toEqual({ intent: { kind: "none" } });
  });

  it("throws when the output has the wrong shape", () => {
    expect(() => toIntent({ intent: { kind: "start" } }, countNotTip.window)).toThrow("wrong shape");
  });

  it("makes no call for an empty window and logs nothing", async () => {
    const { client, create } = clientReturning({ intent: start });
    const log = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");
    expect(await readSplitIntent({ groupId: "g", messages: [] }, undefined, new Map(), { client })).toEqual({ intent: { kind: "none" }, usage: null });
    expect(create).not.toHaveBeenCalled();
    const reading = await readSplitIntent(countNotTip.window, undefined, countNotTip.names, { client });
    expect(reading).toHaveProperty("intent.payerId", "1007");
    expect((create.mock.calls[0] as unknown[] | undefined)?.[0]).toMatchObject({ input: renderInput(countNotTip.window, undefined, countNotTip.names), store: false });
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("intent prompt examples", () => {
  const labelled = new Map(loadIntents().map((entry) => [entry.id, entry]));

  it.each(examples.map((example) => [example.windowId, example] as const))(
    "%s comes from the training half and matches its labels",
    (windowId, example) => {
      const entry = labelled.get(windowId);
      expect(entry?.split).toBe("train");
      if (!entry) return;
      expect(example.input).toBe(renderInput(entry.window, entry.openSplit, entry.names));
      const result = toIntent({ intent: example.intent }, entry.window, entry.openSplit, entry.names);
      if ("rejection" in entry.outcome) {
        expect(result).toEqual(entry.outcome);
        return;
      }
      if (!("intent" in result)) throw new Error(`rejected: ${result.rejection}`);
      expect(intentFields(result.intent)).toEqual(intentFields(entry.outcome.intent));
    },
  );
});

describe("per-person shares and members who share a name", () => {
  const sam = "1001";
  const noah = "1004";
  const maya1 = "+14155551111";
  const maya2 = "+14155552222";
  const maya3 = "+14155553333";
  const roster = new Map([[sam, "sam"], [maya1, "maya"], [maya2, "maya"], [noah, "noah"]]);
  const blank: Omit<ModelIntent, "kind"> = {
    messageIds: ["1"], total: null, count: null, memberIds: [], names: [], removeMemberIds: [], claims: [],
    tipPercent: null, tipAmount: null, closeSeats: false,
  };
  const say = (text: string, from: string, intent: Partial<ModelIntent>, names: ReadonlyMap<string, string> = roster) =>
    toIntent({ intent: { ...blank, kind: "start", ...intent } },
      { groupId: "g", messages: [{ messageId: "1", memberId: from, memberName: names.get(from) ?? "", text, at: 0 }] }, undefined, names);

  it("reads the bill, not a per-person share, and takes the share's ways as the count", () => {
    for (const text of ["sushi was $120, split it, $40 each", "sushi was $120 total, split it, $40 per person",
      "split the $120 sushi, $40 apiece", "split $120 for sushi, $40 a head", "sushi was $120, split it, we each owe $40",
      "sushi was $120, split it, 40 dollars each"]) {
      expect(say(text, sam, { total: "$120" }), text).toMatchObject({ intent: { total: usd(120), count: 3 } });
    }
    // Each share within a cent of the bill's three ways.
    expect(say("dinner was $100, split it, $33.33 each", sam, { total: "$100" })).toMatchObject({ intent: { total: usd(100), count: 3 } });
  });

  it("never reads the share as the bill, and asks when the share doesn't fit the bill, the count or who's named", () => {
    expect(say("sushi was $120, split it, $40 each", sam, { total: "$40" })).toEqual({ rejection: "amount_not_in_message" });
    expect(say("sushi was $120, split it, $35 each", sam, { total: "$120" })).toEqual({ rejection: "ambiguous_amount" });
    expect(say("sushi was $120, split 4, $40 each", sam, { total: "$120", count: "4" })).toEqual({ rejection: "ambiguous_amount" });
    expect(say("sushi was $120, split with noah, kai and dev, $40 each", sam, { total: "$120", memberIds: [noah], names: ["kai", "dev"] }))
      .toEqual({ rejection: "ambiguous_amount" });
    expect(say("sushi was $120 plus $20 tip, split it, $40 each", sam, { total: "$120", tipAmount: "$20" })).toEqual({ rejection: "ambiguous_amount" });
    expect(say("sushi was $120, split it, $40 each, $30 each", sam, { total: "$120" })).toEqual({ rejection: "ambiguous_amount" });
    // A share and no bill: the share is never a total, and the number isn't dropped either.
    expect(say("split it, $40 each", sam, {})).toEqual({ rejection: "number_omitted" });
  });

  it("seats the other maya when one of two mayas names her, by id or as a name", () => {
    const text = "sushi was $120, split with me, the other maya, and noah";
    expect(say(text, maya1, { total: "$120", memberIds: [maya2, noah] }))
      .toMatchObject({ intent: { payerId: maya1, memberIds: [maya2, noah], names: [] } });
    expect(say(text, maya1, { total: "$120", memberIds: [noah], names: ["the other maya"] }))
      .toMatchObject({ intent: { payerId: maya1, memberIds: [noah, maya2], names: [] } });
    // "maya" beside the speaker's own "me" is the other one too.
    expect(say("sushi was $120, split with me, maya and noah", maya1, { total: "$120", memberIds: [maya2, noah] }))
      .toMatchObject({ intent: { memberIds: [maya2, noah] } });
  });

  it("asks which maya when the words can't tell them apart", () => {
    const which = { rejection: "ambiguous_member", memberIds: [maya1, maya2] };
    expect(say("sushi was $120, split with maya and noah", sam, { total: "$120", memberIds: [maya1, noah] })).toEqual(which);
    expect(say("sushi was $120, split with maya and noah", sam, { total: "$120", memberIds: [noah], names: ["maya"] })).toEqual(which);
    expect(say("sushi was $120, split with the other maya", sam, { total: "$120", names: ["the other maya"] })).toEqual(which);
    // A maya who doesn't put herself in: "maya" could be either.
    expect(say("sushi was $120, split with maya and noah", maya1, { total: "$120", memberIds: [maya2, noah] })).toEqual(which);
    // Three mayas: "the other maya" is one of two.
    const three = new Map([...roster, [maya3, "maya"]]);
    expect(say("sushi was $120, split with me and the other maya", maya1, { total: "$120", names: ["the other maya"] }, three))
      .toEqual({ rejection: "ambiguous_member", memberIds: [maya2, maya3] });
    // Left out stays left out.
    expect(say("sushi was $120, split with me and noah, not the other maya", maya1, { total: "$120", memberIds: [maya2, noah] }))
      .toEqual({ rejection: "member_not_named" });
  });

  it("asks which maya when the read drops a maya the message names", () => {
    const which = { rejection: "ambiguous_member", memberIds: [maya1, maya2] };
    expect(say("sushi was $120, split with noah and maya", sam, { total: "$120", memberIds: [noah] })).toEqual(which);
    // A maya left out is no ask, and nor is one the words already told apart.
    for (const text of ["sushi was $120, split with noah, not maya", "sushi was $120, split with noah without maya"]) {
      expect(say(text, sam, { total: "$120", memberIds: [noah] }), text).toMatchObject({ intent: { memberIds: [noah] } });
    }
    expect(say("sushi was $120, split with me, the other maya, and noah", maya1, { total: "$120", memberIds: [maya2, noah] }))
      .toMatchObject({ intent: { memberIds: [maya2, noah] } });
  });
});

describe("the group's members, spoken or not", () => {
  const farah = "+14155554001";
  const simone = "+14155554002";
  const caleb = "+14155554003";
  const jordan1 = "+14155553333";
  const jordan2 = "+14155554444";
  const roster = new Map([[farah, "farah"], [simone, "simone"], [caleb, "caleb"], [jordan1, "jordan"], [jordan2, "jordan"]]);
  const blank: Omit<ModelIntent, "kind"> = {
    messageIds: ["1"], total: null, count: null, memberIds: [], names: [], removeMemberIds: [], claims: [],
    tipPercent: null, tipAmount: null, closeSeats: false,
  };
  const windowOf = (text: string, from: string, names: ReadonlyMap<string, string>) =>
    ({ groupId: "g", messages: [{ messageId: "1", memberId: from, memberName: names.get(from) ?? "", text, at: 0 }] });
  const say = (text: string, from: string, intent: Partial<ModelIntent>, names: ReadonlyMap<string, string> = roster) =>
    toIntent({ intent: { ...blank, kind: "start", ...intent } }, windowOf(text, from, names), undefined, names);

  it("shows the model every member, with the names Bluff says them by", () => {
    const lines = renderInput(windowOf("uber was $60, split between simone, farah, and caleb", simone, roster), undefined, roster).split("\n");
    expect(JSON.parse(lines[1] ?? "")).toEqual({ members: [...roster].map(([memberId, name]) => ({ memberId, name })) });
  });

  it("seats a member who hasn't spoken when the read gives them as a name", () => {
    const text = "uber was $60, split between simone, farah, and caleb";
    for (const names of [["caleb"], ["farah", "caleb"], ["simone", "farah", "caleb"]]) {
      expect(say(text, simone, { total: "$60", memberIds: names.includes("farah") ? [] : [farah], names }), names.join())
        .toMatchObject({ intent: { payerId: simone, memberIds: expect.arrayContaining([farah, caleb]), names: [] } });
    }
    expect(say(text, simone, { total: "$60", names: ["farah", "caleb"] })).toMatchObject({ intent: { memberIds: [farah, caleb] } });
  });

  it("keeps guests as guests, a left-out member out, and asks which of two who share a name", () => {
    expect(say("dinner was $90, split with caleb and sam's friend", farah, { total: "$90", names: ["caleb", "sam's friend"] }))
      .toMatchObject({ intent: { memberIds: [caleb], names: ["sam's friend"] } });
    expect(say("dinner was $90, split with simone, not caleb", farah, { total: "$90", memberIds: [simone], names: ["caleb"] }))
      .toEqual({ rejection: "member_not_named" });
    expect(say("ramen was $24, split with me and jordan", farah, { total: "$24", memberIds: [farah], names: ["jordan"] }))
      .toEqual({ rejection: "ambiguous_member", memberIds: [jordan1, jordan2] });
  });

  it("seats the jordan picked by the end of a handle, as Bluff says them", () => {
    for (const text of ["ramen was $24, split with me and jordan 3333", "ramen was $24, split with me and jordan …3333"]) {
      expect(say(text, farah, { total: "$24", names: ["jordan 3333"] }), text)
        .toMatchObject({ intent: { payerId: farah, total: usd(24), memberIds: [jordan1], names: [] } });
      expect(say(text, farah, { total: "$24", memberIds: [jordan1] }), text)
        .toMatchObject({ intent: { payerId: farah, total: usd(24), memberIds: [jordan1], names: [] } });
    }
    // An end that fits neither jordan asks which.
    expect(say("ramen was $24, split with me and jordan 5555", farah, { total: "$24", names: ["jordan 5555"] }))
      .toEqual({ rejection: "ambiguous_member", memberIds: [jordan1, jordan2] });
  });

  it("reads four digits after a name as the end of a handle, not a second amount, beside a \"$\" bill", () => {
    const kinds = (text: string) => numberTokens(text).map((token) => `${token.kind}:${token.text}`);
    expect(kinds("ramen was $24, split with me and jordan 3333")).toEqual(["money:24"]);
    expect(kinds("ramen was $24, split with chris …1111 and jordan")).toEqual(["money:24"]);
    // Still an amount: after a word an amount follows, without a "$" bill, or not four digits.
    expect(kinds("ramen was $24, no it was 2400 split")).toEqual(["money:24", "money:2400"]);
    expect(kinds("ramen and 2400 split")).toEqual(["money:2400"]);
    expect(kinds("ramen was 24, split with jordan 3333")).toEqual(["money:24", "money:3333"]);
    expect(kinds("ramen was $24, split with jordan 33")).toEqual(["money:24", "money:33"]);
  });

  it("seats the jordan picked by an answer, once the other is named apart", () => {
    const named = new Map([...roster, [jordan2, "jordan 4444"]]);
    expect(say("ramen was $24, split with me and jordan", farah, { total: "$24", memberIds: [farah], names: ["jordan"] }, named))
      .toMatchObject({ intent: { payerId: farah, memberIds: [jordan1], names: [] } });
  });
});
