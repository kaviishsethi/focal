import { config, decideOffer } from "./src/basket/index.ts";
import type { Belief, Member } from "./src/basket/index.ts";
import { loadCatalog, now } from "./test/fixtures/load.ts";

const member: Member = { id: "sam", name: "Sam", maxLossMicro: config.defaultMaxLossMicro };
const thread: Belief = {
  id: "character-thread",
  groupId: "demo",
  memberId: member.id,
  messageIds: ["sam-1", "maya-1"],
  quote: "lol jensen's cooking again, i'm not selling",
  subject: "NVIDIA",
  direction: "up",
  horizon: "weeks",
  confidence: "medium",
  tell: null,
  at: now,
};

const examples: [label: string, belief: Partial<Belief>][] = [
  ["character thread", {}],
  ["high-confidence nvda", { quote: "nvda's going higher this month", confidence: "high" }],
  ["high-confidence btc", { subject: "Bitcoin", quote: "btc clears 60k this week", horizon: "week", confidence: "high" }],
  ["medium-confidence btc", { subject: "Bitcoin", quote: "i think btc clears 60k this week", horizon: "week" }],
  ["low-confidence btc", { subject: "Bitcoin", quote: "btc might clear 60k this week", horizon: "week", confidence: "low" }],
  ["hedged nvda", { quote: "nvda goes up, not financial advice", tell: "not financial advice" }],
  ["bearish nvda", { quote: "nvda's headed down this month", direction: "down", confidence: "high" }],
  ["unknown subject", { subject: "the fed", quote: "the fed is going higher" }],
];

const catalog = loadCatalog(true);
console.log("Fixture demo at 2026-12-02T01:00:00Z (includes constructed Jupiter depth)");
for (const [label, override] of examples) {
  const decision = decideOffer({ ...thread, ...override, id: label }, member, [], catalog, now);
  console.log(`\n${label} — ${decision.kind === "offer" ? "offer" : `none (${decision.reason})`}`);
  if (decision.kind === "offer") {
    console.log(decision.text.chatLines.join("\n"));
    console.log(decision.text.card.lines.join("\n"));
    console.log(`[${decision.text.card.buttonLabel}]`);
  }
}
