// A member's agents: their names, what their words watch, the DM's agent commands, and alerts that fire once and only
// ever ask the member to confirm. Nothing here has an executor to reach.
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentStore, createAgentRunner, deriveAgentName, evaluateAgent, extractAgentSpec, isQuietHours, liveTriggerValue,
  parseAgentCommand, toDashboardAgent,
} from "../src/agents/index.ts";
import type { AgentRecord, AgentSpec } from "../src/agents/index.ts";
import { recordedCatalog } from "../src/bot/catalog.ts";
import { PaperExecutor } from "../src/bot/executor.ts";
import { createChatLoop } from "../src/bot/loop.ts";
import type { CatalystLookup } from "../src/bot/lookup.ts";
import { ChatMembers } from "../src/bot/members.ts";
import { BotStorage } from "../src/bot/storage.ts";
import { dmGroupId, handleFallback } from "../src/bot/transport.ts";
import type { ChatTransport } from "../src/bot/transport.ts";
import { ChatIdentities } from "../src/wallets/identities.ts";
import { WalletStorage } from "../src/wallets/storage.ts";
import { DemoCatalog } from "./fixtures/catalog.ts";

// Noon in New York: outside quiet hours.
const noon = Date.parse("2026-12-02T17:00:00Z");
const hour = 3_600_000;
const sam = "+14155550001";
const maya = "+14155550002";

const demo = () => new DemoCatalog(noon);
const spec = (focus: string, catalog = demo()) => extractAgentSpec(focus, catalog.forTime(noon), noon);

function agentOf(focus: string, overrides: Partial<AgentRecord> = {}, catalog = demo()): AgentRecord {
  return {
    ...spec(focus, catalog), id: "a1", handle: sam, status: "live", lastCheckedAt: null, lastAlertAt: null, lastAlertText: null,
    createdAt: noon, ...overrides,
  };
}

describe("an agent's name", () => {
  it.each([
    ["cover everything on nvidia", "Nvidia Analyst"],
    ["be my ai & crypto desk", "AI & Crypto"],
    ["make focal my nvda analyst", "NVDA Analyst"],
    ["watch nvda", "NVDA Analyst"],
    ["track solana", "Solana Analyst"],
    ["if sol drops below $190, text me to buy $50", "SOL Dip Watcher"],
    ["alert me if bitcoin breaks above $100k", "BTC Breakout Watcher"],
    ["if fed cut odds cross 70% text me", "Fed Cut Odds Watcher"],
    ["ping me when the odds of an openai ipo before 2027 go above 40%", "Openai IPO Odds Watcher"],
  ])("%j is %j", (focus, name) => {
    expect(deriveAgentName(focus)).toBe(name);
  });

  it("is at most four words and 40 characters", () => {
    const name = deriveAgentName("be my semiconductors and hyperscalers and quantum computing desk");
    expect(name.split(" ").length).toBeLessThanOrEqual(4);
    expect(name.length).toBeLessThanOrEqual(40);
    expect(name).toBe("Semiconductors and Hyperscalers and");
  });
});

describe("what an agent watches", () => {
  it("reads a dip trigger with the buy the member would confirm", () => {
    expect(spec("if sol drops below $190, text me to buy $50")).toEqual({
      name: "SOL Dip Watcher", focus: "if sol drops below $190, text me to buy $50", kind: "trigger", symbols: ["SOL"],
      trigger: { kind: "price", symbol: "SOL", direction: "below", targetValue: 190, action: { side: "buy", amountUsd: 50 } },
    } satisfies AgentSpec);
  });

  it("reads thousands, leverage and a level with no direction word", () => {
    expect(spec("alert me if btc goes above $85k").trigger).toEqual({ kind: "price", symbol: "BTC", direction: "above", targetValue: 85_000 });
    expect(spec("if bitcoin breaks $100k, text me to short $20 5x").trigger).toEqual({
      kind: "price", symbol: "BTC", direction: "above", targetValue: 100_000, action: { side: "short", amountUsd: 20, leverage: 5 },
    });
    expect(spec("text me if eth dips under 3,000.50 so i can long $25 3x").trigger).toEqual({
      kind: "price", symbol: "ETH", direction: "below", targetValue: 3000.5, action: { side: "long", amountUsd: 25, leverage: 3 },
    });
    // nvda's at $142: "hits 150" is a level above it, "hits 120" one below.
    expect(spec("ping me if nvda hits 150").trigger).toMatchObject({ symbol: "NVDA", direction: "above", targetValue: 150 });
    expect(spec("ping me if nvda hits 120").trigger).toMatchObject({ symbol: "NVDA", direction: "below", targetValue: 120 });
  });

  it("reads an odds trigger on the open event its words name", () => {
    expect(spec("if fed cut odds cross 70% text me")).toEqual({
      name: "Fed Cut Odds Watcher", focus: "if fed cut odds cross 70% text me", kind: "trigger", symbols: [],
      trigger: { kind: "odds", symbol: "jup-fed-dec", direction: "above", targetValue: 70, outcome: "yes" },
    } satisfies AgentSpec);
    expect(spec("alert me if fed cut odds drop below 40¢ so i can buy yes $20").trigger).toEqual({
      kind: "odds", symbol: "jup-fed-dec", direction: "below", targetValue: 40, outcome: "yes", action: { side: "yes", amountUsd: 20 },
    });
  });

  it("makes anything else an analyst beat on what it names", () => {
    expect(spec("cover everything on nvidia")).toEqual({
      name: "Nvidia Analyst", focus: "cover everything on nvidia", kind: "analyst", symbols: ["NVDA"], trigger: null,
    } satisfies AgentSpec);
    expect(spec("make focal my btc and eth analyst")).toMatchObject({ kind: "analyst", symbols: ["BTC", "ETH"], trigger: null });
    expect(spec("be my ai & crypto desk")).toMatchObject({ name: "AI & Crypto", kind: "analyst", symbols: [] });
    expect(spec("watch gold")).toMatchObject({ kind: "analyst", symbols: ["XAU"] });
  });
});

describe("a DM's agent words", () => {
  it.each([
    "make focal my nvda analyst", "be my ai & crypto desk", "watch nvda", "track solana", "cover everything on nvidia",
    "alert me if sol drops below $190", "text me when btc breaks $100k", "ping me if fed cut odds cross 70%",
    "if sol drops below $190, text me to buy $50", "if fed cut odds cross 70% text me", "set an alert for btc above 100k",
  ])("%j makes an agent", (text) => {
    expect(parseAgentCommand(text)).toEqual({ kind: "create", focus: text });
  });

  it.each(["agents", "my agents", "watchers", "My Watchers", "list agents", "show my agents"])("%j lists them", (text) => {
    expect(parseAgentCommand(text)).toEqual({ kind: "list" });
  });

  it.each([
    ["pause nvda analyst", { kind: "pause", query: "nvda analyst" }],
    ["pause my sol watcher", { kind: "pause", query: "sol watcher" }],
    ["resume sol", { kind: "resume", query: "sol" }],
    ["unpause nvda analyst", { kind: "resume", query: "nvda analyst" }],
    ["stop watching sol", { kind: "delete", query: "sol" }],
    ["delete agent nvda analyst", { kind: "delete", query: "nvda analyst" }],
    ["remove sol watcher", { kind: "delete", query: "sol watcher" }],
  ])("%j is %j", (text, command) => {
    expect(parseAgentCommand(text)).toEqual(command);
  });

  it.each([
    "nvda rips this week", "lol jensen's cooking again, i'm not selling", "watch nvda rip", "sol to 300",
    "if nvda rips this week i'm buying more", "if sol drops below 190 i'm out", "why is nvda down?", "what's sol at?",
    "watch me", "cover the bill", "portfolio", "balance", "invest 50", "buy", "50", "fold", "help", "dashboard", "call 20",
    "agents?", "make focal", "pause", "alert me if sol drops below 190?",
  ])("%j is no agent ask", (text) => {
    expect(parseAgentCommand(text)).toBeUndefined();
  });
});

describe("an agent's alerts", () => {
  it("reads live prices and odds", () => {
    const catalog = demo();
    const live = catalog.forTime(noon);
    expect(liveTriggerValue({ kind: "price", symbol: "SOL", direction: "below", targetValue: 190 }, live, noon)).toBe(218);
    expect(liveTriggerValue({ kind: "odds", symbol: "jup-fed-dec", direction: "above", targetValue: 70 }, live, noon)).toBe(62);
    expect(liveTriggerValue({ kind: "odds", symbol: "jup-fed-dec", direction: "above", targetValue: 70, outcome: "no" }, live, noon)).toBe(38);
    // A trigger set on words no market matched yet resolves them live.
    expect(liveTriggerValue({ kind: "odds", symbol: "fed cut", direction: "above", targetValue: 70 }, live, noon)).toBe(62);
    expect(liveTriggerValue({ kind: "price", symbol: "NOPE", direction: "above", targetValue: 1 }, live, noon)).toBeNull();
    expect(toDashboardAgent(agentOf("if sol drops below $190"), live, noon)).toMatchObject({
      id: "a1", trigger: { symbol: "SOL", targetValue: 190, currentValue: 218 },
    });
    expect(toDashboardAgent(agentOf("watch nvda"), live, noon)).not.toHaveProperty("handle");
  });

  it("fires a price trigger at its line, with one catalyst, asking only for confirmation", async () => {
    const catalog = demo();
    const agent = agentOf("if sol drops below $190, text me to buy $50");
    expect(await evaluateAgent(agent, catalog.forTime(noon), noon)).toBeNull();
    catalog.marks.set("SOL", 188_400_000n);
    expect(await evaluateAgent(agent, catalog.forTime(noon), noon)).toEqual({
      alertText: "sol hit $188.40 (below your $190 trigger). want the $50 sol buy? confirm it on your dashboard. nothing buys on its own.",
      triggered: true,
    });
    const lookup: CatalystLookup = async () => "Solana's network had an outage this morning.";
    expect((await evaluateAgent(agent, catalog.forTime(noon), noon, lookup))?.alertText)
      .toBe("sol hit $188.40 (below your $190 trigger). solana's network had an outage this morning. want the $50 sol buy? confirm it on your dashboard. nothing buys on its own.");
    // A lookup that fails is no catalyst; the alert still goes.
    const broken: CatalystLookup = async () => { throw new Error("search down"); };
    expect((await evaluateAgent(agent, catalog.forTime(noon), noon, broken))?.alertText).toMatch(/^sol hit \$188\.40/);
    expect(await evaluateAgent({ ...agent, status: "paused" }, catalog.forTime(noon), noon)).toBeNull();
  });

  it("fires an odds trigger", async () => {
    const catalog = demo();
    const agent = agentOf("if fed cut odds cross 70% text me");
    expect(await evaluateAgent(agent, catalog.forTime(noon), noon)).toBeNull();
    catalog.yesCents.set("jup-fed-dec", 72);
    expect(await evaluateAgent(agent, catalog.forTime(noon), noon)).toEqual({
      alertText: "yes on 25 bps decrease is 72¢ (above your 70¢ trigger). say \"resume fed cut odds watcher\" to watch it again.",
      triggered: true,
    });
  });

  it("texts an analyst's fresh catalyst, at most once per cooldown and never in quiet hours", async () => {
    const catalog = demo();
    let news = "nvidia reported record data center revenue.";
    const lookup = vi.fn<CatalystLookup>(async () => news);
    const agent = agentOf("cover everything on nvidia");
    expect(await evaluateAgent(agent, catalog.forTime(noon), noon)).toBeNull();
    expect(await evaluateAgent(agent, catalog.forTime(noon), noon, lookup)).toEqual({
      alertText: "nvidia analyst — nvda's at $142.00. nvidia reported record data center revenue.", triggered: false,
    });
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ kind: "catalyst", subject: "nvda" }), noon);
    const alerted = { ...agent, lastAlertAt: noon, lastCheckedAt: noon, lastAlertText: "nvidia analyst — nvda's at $142.00. nvidia reported record data center revenue." };
    lookup.mockClear();
    news = "nvidia announced a new chip.";
    expect(await evaluateAgent(alerted, catalog.forTime(noon), noon + 2 * hour, lookup)).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    // Past the cooldown: the same news again is nothing new, and a new one is texted.
    news = "nvidia reported record data center revenue.";
    expect(await evaluateAgent(alerted, catalog.forTime(noon), noon + 7 * hour, lookup)).toBeNull();
    news = "nvidia announced a new chip.";
    expect((await evaluateAgent(alerted, catalog.forTime(noon), noon + 7 * hour, lookup))?.alertText).toBe("nvidia analyst — nvda's at $142.00. nvidia announced a new chip.");
    // 11:30pm in New York.
    const late = Date.parse("2026-12-03T04:30:00Z");
    expect(isQuietHours(late)).toBe(true);
    expect(isQuietHours(noon)).toBe(false);
    lookup.mockClear();
    expect(await evaluateAgent(agent, catalog.forTime(late), late, lookup)).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("the agent runner", () => {
  const db = () => new DatabaseSync(":memory:");

  it("fires a trigger once, marks it triggered, and resumes it on ask", async () => {
    const store = new AgentStore(db());
    const catalog = demo();
    const watcher = store.create(sam, spec("if sol drops below $190, text me to buy $50"), noon);
    const paused = store.create(sam, spec("if sol drops below $200"), noon);
    store.setStatus(sam, paused.id, "paused", noon);
    const sendDm = vi.fn(async (_handle: string, _text: string, _link?: string) => true);
    let clock = noon;
    const runner = createAgentRunner({ store, catalog, sendDm, dashboardUrl: "https://focal.example/dashboard", now: () => clock });

    await runner.tick();
    expect(sendDm).not.toHaveBeenCalled();
    expect(store.get(sam, watcher.id)?.lastCheckedAt).toBe(noon);

    catalog.marks.set("SOL", 188_400_000n);
    clock += 60_000;
    await runner.tick();
    expect(sendDm).toHaveBeenCalledTimes(1);
    expect(sendDm).toHaveBeenCalledWith(sam, expect.stringMatching(/^sol hit \$188\.40 \(below your \$190 trigger\)\..*confirm it on your dashboard/), "https://focal.example/dashboard");
    expect(store.get(sam, watcher.id)).toMatchObject({ status: "triggered", lastAlertAt: clock });

    await runner.tick();
    expect(sendDm).toHaveBeenCalledTimes(1);
    store.setStatus(sam, watcher.id, "live", clock);
    await runner.tick();
    expect(sendDm).toHaveBeenCalledTimes(2);
    await runner.stop();
  });

  it("keeps a trigger live when its alert can't be sent, and retries it later", async () => {
    const store = new AgentStore(db());
    const catalog = demo();
    const watcher = store.create(sam, spec("if sol drops below $190"), noon);
    catalog.marks.set("SOL", 180_000_000n);
    const lookup = vi.fn<CatalystLookup>(async () => null);
    const sendDm = vi.fn(async (_handle: string, _text: string, _link?: string) => false);
    let clock = noon;
    const runner = createAgentRunner({ store, catalog, lookup, sendDm, now: () => clock, logger: { warn: () => {} } });
    await runner.tick();
    clock += 60_000;
    await runner.tick();
    expect(sendDm).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(store.get(sam, watcher.id)).toMatchObject({ status: "live", lastAlertAt: null });
    clock += 15 * 60_000;
    sendDm.mockResolvedValue(true);
    await runner.tick();
    expect(sendDm).toHaveBeenCalledTimes(2);
    expect(store.get(sam, watcher.id)?.status).toBe("triggered");
  });

  it("fires odds triggers, keeps analysts to their cooldown, and runs one tick at a time", async () => {
    const store = new AgentStore(db());
    const catalog = demo();
    store.create(sam, spec("if fed cut odds cross 70% text me"), noon);
    const analyst = store.create(maya, spec("cover everything on nvidia"), noon);
    let release = () => {};
    const lookup = vi.fn<CatalystLookup>(() => new Promise((resolve) => {
      release = () => resolve("nvidia reported record data center revenue.");
    }));
    const sendDm = vi.fn(async (_handle: string, _text: string, _link?: string) => true);
    let clock = noon;
    const runner = createAgentRunner({ store, catalog, lookup, sendDm, now: () => clock });
    catalog.yesCents.set("jup-fed-dec", 71);
    const first = runner.tick();
    expect(runner.tick()).toBe(first);
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
    release();
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
    release();
    await first;
    expect(sendDm.mock.calls.map(([handle, text]) => [handle, text])).toEqual([
      [sam, expect.stringMatching(/^yes on 25 bps decrease is 71¢ \(above your 70¢ trigger\)\. nvidia reported/)],
      [maya, "nvidia analyst — nvda's at $142.00. nvidia reported record data center revenue."],
    ]);
    expect(store.get(maya, analyst.id)).toMatchObject({ status: "live", lastAlertAt: noon });

    // An hour on, the analyst is inside its cooldown: no lookup at all.
    clock += hour;
    lookup.mockClear();
    await runner.tick();
    expect(lookup).not.toHaveBeenCalled();
    expect(sendDm).toHaveBeenCalledTimes(2);
    await runner.stop();
  });
});

describe("agents in a DM", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function harness() {
    vi.useFakeTimers();
    vi.setSystemTime(noon);
    const db = new DatabaseSync(":memory:");
    const wallets = new WalletStorage(db);
    const storage = new BotStorage(db);
    const identities = new ChatIdentities(db);
    const members = new ChatMembers(db, wallets, identities);
    const agents = new AgentStore(db);
    const catalog = recordedCatalog();
    const posted: { groupId: string; text: string; link?: boolean }[] = [];
    let nextId = 1;
    const transport: ChatTransport = {
      app: "imessage", cardFormat: "text", limits: { messages: 30, windowMs: 60_000, typingRefreshMs: 60_000 },
      send: vi.fn(async (groupId, text, { link }) => {
        posted.push({ groupId, text, link });
        return `focal-${nextId++}`;
      }),
      react: async () => {}, typing: async () => {}, direct: async () => {},
    };
    const readBeliefs = vi.fn(async () => []);
    const loop = createChatLoop({
      transport, storage, members, identities, wallets, executor: new PaperExecutor(db, { perps: (now) => catalog.forTime(now).perps }),
      catalog, readBeliefs, readMarkets: async () => [], logger: { warn: vi.fn(), info: vi.fn() }, random: () => 0,
      publicUrl: "https://focal.example", agents,
    });
    const dm = dmGroupId("imessage", sam);
    let event = 0;
    const message = async (text: string) => {
      const id = String(++event);
      const received = loop.receive({
        kind: "message", eventId: `event-${id}`, groupId: dm, messageId: id, handle: sam, fallbackName: handleFallback(sam),
        text, media: [], original: true, at: Date.now(), directed: true, directedText: text, chatKind: "dm",
      });
      await vi.advanceTimersByTimeAsync(5_000);
      await received;
    };
    let seen = 0;
    const fresh = () => {
      const lines = posted.slice(seen).map(({ text }) => text);
      seen = posted.length;
      return lines;
    };
    return { db, agents, catalog, loop, dm, message, fresh, readBeliefs, posted };
  }

  it("makes, lists, pauses and alerts on agents, and never trades", async () => {
    const h = harness();
    await h.message("make focal my nvda analyst");
    expect(h.fresh()).toEqual([expect.stringMatching(/^nvda analyst is live\. i'll text you real news on nvda/)]);
    await h.message("if sol drops below $190, text me to buy $50");
    expect(h.fresh()).toEqual([expect.stringMatching(/^sol dip watcher is live\. i'll text you once sol's at or below \$190 \(\$[\d.,]+ now\), and you confirm the \$50 buy yourself\. nothing trades on its own\.$/)]);
    await h.message("agents");
    expect(h.fresh()).toEqual(["your agents:\nsol dip watcher: sol below $190 (live)\nnvda analyst: news on nvda (live)"]);
    await h.message("pause nvda analyst");
    expect(h.fresh()).toEqual(["paused nvda analyst. say \"resume nvda analyst\" to start it again."]);
    expect(h.agents.list(sam).map(({ name, status }) => [name, status])).toEqual([["SOL Dip Watcher", "live"], ["NVDA Analyst", "paused"]]);
    await h.message("pause doge");
    expect(h.fresh()).toEqual(["no agent called \"doge\". say \"agents\" to see yours."]);
    // None of it reached the take reader.
    expect(h.readBeliefs).not.toHaveBeenCalled();

    // SOL dips: the runner texts the DM, with the dashboard link to confirm on, and nothing is bought.
    const dipped = {
      forTime: (now: number) => {
        const live = h.catalog.forTime(now);
        return { ...live, perps: live.perps.map((perp) => (perp.symbol === "SOL" ? { ...perp, mark: 188_400_000n } : perp)) };
      },
    };
    const runner = createAgentRunner({
      store: h.agents, catalog: dipped, dashboardUrl: "https://focal.example/dashboard",
      sendDm: (handle, text, link) => h.loop.notify(dmGroupId("imessage", handle), text, link),
    });
    const ticked = runner.tick();
    // A line focal starts itself is paced like a card.
    await vi.advanceTimersByTimeAsync(60_000);
    await ticked;
    expect(h.posted.slice(-2)).toEqual([
      { groupId: h.dm, text: "sol hit $188.40 (below your $190 trigger). want the $50 sol buy? confirm it on your dashboard. nothing buys on its own." },
      { groupId: h.dm, text: "https://focal.example/dashboard", link: true },
    ]);
    expect(h.agents.list(sam)[0]?.status).toBe("triggered");
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM money_confirmations").get()?.n).toBe(0);
    expect(await h.loop.notify("group-1", "never in a group")).toBe(false);
    await runner.stop();
    await h.loop.stop();
  });
});
