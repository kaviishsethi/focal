import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { MICRO_PER_CENT } from "../../src/basket/config.ts";
import { splitConfig } from "../../src/split/config.ts";
import { examples, readSplitIntent, renderInput, toIntent } from "../../src/split/intent.ts";
import type { SplitClient } from "../../src/split/model.ts";
import { readReceipt, toReceipt } from "../../src/split/receipt.ts";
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

  it("allows a cent per item between the items and the subtotal, and a cent on the total, and no more", () => {
    // 4 items: 50.50 can be read as anything from 50.46 to 50.54.
    expect(toReceipt({ ...thai, subtotal: "50.54", total: "65.12" })).toHaveProperty("receipt");
    expect(toReceipt({ ...thai, subtotal: "50.55", total: "65.13" })).toEqual({ rejection: "items_off_subtotal" });
    expect(toReceipt({ ...thai, total: "65.09" })).toHaveProperty("receipt");
    expect(toReceipt({ ...thai, total: "65.10" })).toEqual({ rejection: "parts_off_total" });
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
  const labelled = new Map(loadIntents().map((entry) => [entry.id, entry]));
  const get = (id: string) => {
    const entry = labelled.get(id);
    if (!entry) throw new Error(`${id} is missing`);
    return entry;
  };
  const blank: Omit<ModelIntent, "kind"> = {
    messageIds: [], total: null, count: null, payerId: null, memberIds: [], names: [], removeMemberIds: [], claims: [],
    tipPercent: null, tipAmount: null,
  };
  const evenCount = get("even-count");
  const start: ModelIntent = { ...blank, kind: "start", messageIds: ["2"], total: "$184", count: "4", payerId: "1001" };
  const read = (intent: Partial<ModelIntent>, entry = evenCount, split: Split | null = entry.openSplit ?? null) =>
    toIntent({ intent: { ...start, ...intent } }, entry.window, split ?? undefined);

  it("keeps a start whose numbers are in the message", () => {
    expect(read({})).toEqual({
      intent: { kind: "start", messageIds: ["2"], payerId: "1001", memberIds: [], names: [], count: 4, total: usd(184), tip: null },
    });
  });

  it("rejects amounts, counts and names that aren't verbatim in the messages it cites, never repairing them", () => {
    expect(read({ total: "$184.00" })).toEqual({ rejection: "amount_not_in_message" });
    expect(read({ total: "184" })).toEqual({ intent: expect.objectContaining({ total: usd(184) }) });
    expect(read({ total: "$18" })).toEqual({ rejection: "amount_not_in_message" });
    expect(read({ total: "$46" })).toEqual({ rejection: "amount_not_in_message" });
    expect(read({ count: "four" })).toEqual({ rejection: "amount_not_in_message" });
    expect(read({ names: ["priya"] })).toEqual({ rejection: "unknown_member" });
    expect(read({ tipPercent: "20" })).toEqual({ rejection: "amount_not_in_message" });
    expect(read({ messageIds: ["1", "2"], total: "$184" })).toHaveProperty("intent");
  });

  it("rejects members, messages and counts that aren't there", () => {
    expect(read({ payerId: "1007" })).toEqual({ rejection: "unknown_member" });
    expect(read({ memberIds: ["1003"] })).toEqual({ rejection: "unknown_member" });
    expect(read({ messageIds: ["9"] })).toEqual({ rejection: "unknown_message" });
    expect(read({ messageIds: ["1"] })).toEqual({ rejection: "not_newest" });
    expect(read({ messageIds: [] })).toEqual({ rejection: "unknown_message" });
    expect(read({ memberIds: ["1002"], count: "4" })).toHaveProperty("intent");
    const window = { ...evenCount.window, messages: [...evenCount.window.messages.slice(0, 1), { ...evenCount.window.messages[1]!, text: "dinner was $184, split 1" }] };
    expect(toIntent({ intent: { ...start, count: "1" } }, window)).toEqual({ rejection: "bad_count" });
  });

  it("needs an open split for claims, tips and corrections, and real items on it", () => {
    const claimShared = get("claim-shared");
    const claim: Partial<ModelIntent> = { kind: "claim", total: null, count: null, payerId: null, claims: [{ itemId: "2", memberIds: ["1003", "1002"] }] };
    expect(read(claim, claimShared)).toHaveProperty("intent.kind", "claim");
    expect(read({ ...claim, claims: [{ itemId: "9", memberIds: ["1003"] }] }, claimShared)).toEqual({ rejection: "unknown_item" });
    expect(read({ ...claim, claims: [{ itemId: "2", memberIds: [] }] }, claimShared)).toEqual({ rejection: "unknown_member" });
    expect(read({ ...claim, claims: [] }, claimShared)).toEqual({ rejection: "nothing_to_do" });
    expect(read(claim, claimShared, null)).toEqual({ rejection: "no_open_split" });
  });

  it("validates tips and corrections against the message and the open split", () => {
    const tip = get("tip-percent");
    const asTip: Partial<ModelIntent> = { kind: "tip", messageIds: ["1"], total: null, count: null, payerId: null };
    expect(read({ ...asTip, tipPercent: "20" }, tip)).toEqual({ intent: { kind: "tip", messageIds: ["1"], tip: { bps: 2_000n } } });
    expect(read({ ...asTip, tipPercent: "20", tipAmount: "20" }, tip)).toEqual({ rejection: "malformed" });
    expect(read({ ...asTip, tipPercent: "2" }, tip)).toEqual({ rejection: "amount_not_in_message" });
    expect(read(asTip, tip)).toEqual({ rejection: "nothing_to_do" });

    const fix = get("correction-total");
    const asFix: Partial<ModelIntent> = { kind: "correction", messageIds: ["1"], count: null, payerId: null };
    expect(read({ ...asFix, total: "$194" }, fix)).toHaveProperty("intent.total", usd(194));
    expect(read({ ...asFix, total: "$195" }, fix)).toEqual({ rejection: "amount_not_in_message" });
    expect(read({ ...asFix, total: null, removeMemberIds: ["1008"] }, fix)).toEqual({ rejection: "unknown_member" });
    expect(read({ ...asFix, total: null }, fix)).toEqual({ rejection: "nothing_to_do" });
    const sushi = get("correction-self-remove");
    expect(read({ ...asFix, total: null, removeMemberIds: ["1005"] }, sushi)).toHaveProperty("intent.remove", ["1005"]);
  });

  it("passes none through", () => {
    expect(read({ kind: "none", messageIds: [] })).toEqual({ intent: { kind: "none" } });
  });

  it("throws when the output has the wrong shape", () => {
    expect(() => toIntent({ intent: { kind: "start" } }, evenCount.window)).toThrow("wrong shape");
  });

  it("makes no call for an empty window and logs nothing", async () => {
    const { client, create } = clientReturning({ intent: start });
    const log = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");
    expect(await readSplitIntent({ groupId: "g", messages: [] }, undefined, new Map(), { client })).toEqual({ intent: { kind: "none" }, usage: null });
    expect(create).not.toHaveBeenCalled();
    await readSplitIntent(evenCount.window, undefined, new Map(), { client });
    expect((create.mock.calls[0] as unknown[] | undefined)?.[0]).toMatchObject({ input: renderInput(evenCount.window, undefined), store: false });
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
      const result = toIntent({ intent: example.intent }, entry.window, entry.openSplit);
      if (!("intent" in result)) throw new Error(`rejected: ${result.rejection}`);
      expect(intentFields(result.intent)).toEqual(intentFields(entry.expected));
    },
  );
});
