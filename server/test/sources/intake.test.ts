// One take from any source, read and decided the same way: the chat's pipeline without a chat.
import { describe, expect, it, vi } from "vitest";
import { MICRO_PER_USD } from "../../src/basket/config.ts";
import type { Belief, EventBelief, PriceBelief } from "../../src/basket/index.ts";
import { recordedCatalog } from "../../src/bot/catalog.ts";
import type { ChatWindow } from "../../src/reader/types.ts";
import { TakeIntakeService } from "../../src/sources/intake.ts";
import type { IntakeDeps } from "../../src/sources/intake.ts";
import type { SourceKind, TakeOrigin } from "../../src/sources/types.ts";
import { now } from "../fixtures/load.ts";

const take = "lol jensen's cooking again, i'm not selling";

/** A price belief on every message in the window whose text names a subject in `subjects`, one per subject. */
function reader(subjects: Record<string, Partial<PriceBelief>[]>) {
  return vi.fn(async (window: ChatWindow): Promise<Belief[]> => window.messages.flatMap((message) =>
    (subjects[message.text] ?? []).map((override, index): Belief => ({
      kind: "price", id: `${message.messageId}#${index}`, groupId: window.groupId, memberId: message.memberId,
      messageIds: [message.messageId], quote: message.text, subject: "NVIDIA", ticker: null, assetClass: "equity",
      direction: "up", horizon: "weeks", confidence: "medium", tell: null, at: message.at, ...override,
    }))));
}

function service(readBeliefs: IntakeDeps["readBeliefs"], extra: Partial<IntakeDeps> = {}) {
  const warn = vi.fn();
  const intake = new TakeIntakeService({
    catalog: recordedCatalog(), readMarkets: async () => [], history: () => [], readBeliefs, warn, now: () => now, ...extra,
  });
  return { intake, warn };
}

const origin = (source: SourceKind, extra: Partial<TakeOrigin> = {}): TakeOrigin =>
  ({ source, authorHandle: `${source}-sam`, authorName: "sam", at: now, ...extra });

describe("TakeIntakeService", () => {
  it("reads and decides a take the same way from every source", async () => {
    const readBeliefs = reader({ [take]: [{}] });
    const { intake } = service(readBeliefs);
    const sources: TakeOrigin[] = [
      origin("web"),
      origin("imessage", { externalId: "msg-1", groupId: "chat-1" }),
      origin("telegram", { externalId: "77", groupId: "-123" }),
      origin("x", { externalId: "1867", url: "https://x.com/sam/status/1867" }),
    ];
    const evaluations = await Promise.all(sources.map((from) => intake.evaluate(take, from)));
    for (const [index, evaluation] of evaluations.entries()) {
      expect(evaluation.origin).toBe(sources[index]);
      expect(evaluation).toMatchObject({ text: take, reason: null });
      expect(evaluation.beliefs).toHaveLength(1);
    }
    const [first, ...rest] = evaluations.map(({ offer }) => offer!);
    for (const offer of rest) {
      expect(offer.basket.legs).toEqual(first!.basket.legs);
      expect(offer.payoff).toEqual(first!.payoff);
      expect(offer.text.card.lines.slice(1)).toEqual(first!.text.card.lines.slice(1));
    }
    expect(first!.basket.legs).toMatchObject([{ kind: "perp", symbol: "NVDA", side: "long" }, { kind: "event", outcome: "yes" }]);
    // The reader saw each take alone, in a window of its own source's chat, under the source's own ID.
    expect(readBeliefs.mock.calls.map(([window]) => [window.groupId, window.messages.map(({ messageId }) => messageId)])).toEqual([
      ["web:web-sam", [`web:${now}`]], ["chat-1", ["msg-1"]], ["-123", ["77"]], ["x:1867", ["1867"]],
    ]);
  });

  it("prices the preview a card would show: the least call, $20 above it, and what $20 pays", async () => {
    const { intake } = service(reader({ [take]: [{}] }));
    const { offer } = await intake.evaluate(take, origin("web"));
    expect(offer).toMatchObject({ minimumMicros: 5_160_000n, previewMicros: 20n * MICRO_PER_USD });
    expect(offer!.payoff.totalCostMicros).toBeLessThanOrEqual(offer!.previewMicros);
    expect(offer!.payoff.maxLossMicros).toBe(offer!.payoff.totalCostMicros);
    expect(offer!.payoff.scenarios.map(({ label }) => label)).toEqual(["wrong", "flat", "right"]);
  });

  it("makes one thesis of several beliefs said in one take", async () => {
    const both = "nvda rips and btc too";
    const { intake } = service(reader({ [both]: [{}, { subject: "Bitcoin", assetClass: "crypto", horizon: "week" }] }));
    const { offer, beliefs } = await intake.evaluate(both, origin("x", { externalId: "1" }));
    expect(beliefs).toHaveLength(2);
    expect(offer!.beliefs.map(({ id }) => id)).toEqual(["1#0", "1#1"]);
    expect(offer!.basket.also).toHaveLength(1);
    expect(offer!.text.chatLines).toEqual(["long nvda and a yes and long btc and a yes. card's below. call?"]);
    expect(offer!.payoff.scenarios[1]!.summary).toBe("nvda flat, btc flat, no bet pays");
  });

  it("says why there's no offer: no take, or the first belief's reason", async () => {
    const { intake } = service(reader({}));
    expect(await intake.evaluate("good morning", origin("web"))).toMatchObject({ beliefs: [], offer: null, reason: "no_take" });

    const claim = (window: ChatWindow): EventBelief[] => window.messages.map((message) => ({
      kind: "event", id: "claim", groupId: window.groupId, memberId: message.memberId, messageIds: [message.messageId],
      quote: message.text, claim: "a thing no market asks about", stance: "yes", topics: ["thing"], horizon: "weeks",
      confidence: "medium", tell: null, at: message.at,
    }));
    const unmatched = service(async (window) => claim(window));
    expect(await unmatched.intake.evaluate("this thing happens", origin("telegram"))).toMatchObject({ offer: null, reason: "no_market" });
  });

  it("counts only beliefs from the take itself", async () => {
    const elsewhere = vi.fn(async (window: ChatWindow): Promise<Belief[]> => (await reader({ [take]: [{}] })(window))
      .map((belief) => ({ ...belief, messageIds: ["another-message"] })));
    const { intake } = service(elsewhere);
    expect(await intake.evaluate(take, origin("web"))).toMatchObject({ beliefs: [], offer: null, reason: "no_take" });
  });

  it("stamps each belief's receipt without waiting on it, and only warns when stamping fails", async () => {
    const stamp = vi.fn(async () => { throw new Error("chain down"); });
    const { intake, warn } = service(reader({ [take]: [{}] }), { receipts: { stamp } });
    const { offer } = await intake.evaluate(take, origin("web", { externalId: "w-1" }));
    expect(offer).not.toBeNull();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith("belief receipt failed", { groupId: "web:w-1", beliefId: "w-1#0" }));
    expect(stamp).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "w-1#0" }));
  });
});
