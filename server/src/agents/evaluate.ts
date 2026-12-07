// Whether an agent has something to say now, deterministically from the live catalog: a trigger fires when its live
// price or odds cross the member's line; an analyst speaks only on a fresh factual catalyst, outside quiet hours and
// at most once per cooldown. An alert only ever asks: no agent buys, sells or sizes anything.
import { MICRO_PER_CENT, MICRO_PER_USD } from "../basket/config.ts";
import { formatPrice } from "../basket/index.ts";
import type { Catalog, EventMarket } from "../basket/types.ts";
import { sanitizeCatalyst, snapshotForSubject } from "../bot/lookup.ts";
import type { CatalystLookup } from "../bot/lookup.ts";
import { livePrice } from "./parse.ts";
import type { AgentRecord, AgentTrigger, DashboardAgent } from "./types.ts";

const hour = 60 * 60_000;

export const agentTiming = {
  /** An analyst's alerts are at least this far apart. */
  analystCooldownMs: 6 * hour,
  /** An analyst's catalyst lookups (a web search each) are at least this far apart. */
  analystResearchMs: hour,
  catalystTimeoutMs: 20_000,
  /** No analyst update from 11pm to 9am New York time. A trigger the member set still fires. */
  quiet: { fromHour: 23, untilHour: 9, timeZone: "America/New_York" },
} as const;

const nyHour = new Intl.DateTimeFormat("en-US", { timeZone: agentTiming.quiet.timeZone, hour: "numeric", hourCycle: "h23" });

export function isQuietHours(now: number): boolean {
  const hourNow = Number(nyHour.format(new Date(now)));
  return hourNow >= agentTiming.quiet.fromHour || hourNow < agentTiming.quiet.untilHour;
}

const cents = (micros: bigint) => Math.round((Number(micros) / Number(MICRO_PER_CENT)) * 10) / 10;
const mid = (buy: bigint | null, sell: bigint | null) => (buy !== null && sell !== null ? (buy + sell) / 2n : buy);

/** The open event an odds trigger watches: its marketId, or the best open match for the words it was set on. */
function oddsMarket(trigger: AgentTrigger, catalog: Catalog, now: number): EventMarket | undefined {
  const byId = catalog.events.find((market) => market.marketId === trigger.symbol);
  const matched = byId ?? catalog.events.find((market) => market.marketId === snapshotForSubject(trigger.symbol, catalog, now).event?.marketId);
  return matched && matched.status === "open" && matched.closesAt > now ? matched : undefined;
}

/** The live value a trigger compares: a perp's mark or a spot price in USD, or an event side's mid in cents. */
export function liveTriggerValue(trigger: AgentTrigger, catalog: Catalog, now: number): number | null {
  if (trigger.kind === "price") return livePrice(trigger.symbol, catalog);
  const market = oddsMarket(trigger, catalog, now);
  if (!market) return null;
  const yes = mid(market.buyYesPriceUsd, market.sellYesPriceUsd);
  if ((trigger.outcome ?? "yes") === "yes") return yes === null ? null : cents(yes);
  const no = mid(market.buyNoPriceUsd, market.sellNoPriceUsd);
  return no !== null ? cents(no) : yes === null ? null : Math.round((100 - cents(yes)) * 10) / 10;
}

export function toDashboardAgent(record: AgentRecord, catalog: Catalog, now: number): DashboardAgent {
  const { handle: _handle, ...agent } = record;
  return { ...agent, trigger: record.trigger && { ...record.trigger, currentValue: liveTriggerValue(record.trigger, catalog, now) } };
}

const thousands = (whole: number) => String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const usd = (value: number) => formatPrice(BigInt(Math.round(value * Number(MICRO_PER_USD))));
/** A level the member named: "$190", "$85,000", "$0.25". */
export const levelLabel = (value: number) => (Number.isInteger(value) ? `$${thousands(value)}` : usd(value));
const centsLabel = (value: number) => `${Number.isInteger(value) ? value : value.toFixed(1)}¢`;

/** One fresh factual sentence on `subject`, or null: a lookup that fails, times out or says nothing is no catalyst. */
async function catalystFor(lookup: CatalystLookup, subject: string, now: number): Promise<string | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), agentTiming.catalystTimeoutMs);
    });
    const found = await Promise.race([lookup({ kind: "catalyst", subject, question: `any news on ${subject}?` }, now), timeout]);
    return sanitizeCatalyst(found);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** What the member asked to confirm, as an alert words it: "the $50 sol buy", "the $20 btc short at 5x", "$20 on yes". */
function actionAsk(trigger: AgentTrigger, label: string): string | null {
  const { action } = trigger;
  if (!action) return null;
  const amount = levelLabel(action.amountUsd);
  if (action.side === "yes" || action.side === "no") return `want ${amount} on ${action.side}? confirm it on your dashboard. nothing buys on its own.`;
  const levered = action.leverage && action.leverage > 1 ? ` at ${action.leverage}x` : "";
  return `want the ${amount} ${label} ${action.side}${levered}? confirm it on your dashboard. nothing buys on its own.`;
}

function triggerAlert(agent: AgentRecord, trigger: AgentTrigger, current: number, catalyst: string | null, catalog: Catalog, now: number): string {
  const side = trigger.direction;
  if (trigger.kind === "price") {
    const label = trigger.symbol.toLowerCase();
    const head = `${label} hit ${usd(current)} (${side} your ${levelLabel(trigger.targetValue)} trigger).`;
    return [head, catalyst, actionAsk(trigger, label) ?? `say "resume ${agent.name.toLowerCase()}" to watch it again.`].filter(Boolean).join(" ");
  }
  const market = oddsMarket(trigger, catalog, now);
  const title = (market && market.title.toLowerCase() !== "yes" ? market.title : market?.eventTitle ?? trigger.symbol).toLowerCase();
  const head = `${trigger.outcome ?? "yes"} on ${title} is ${centsLabel(current)} (${side} your ${centsLabel(trigger.targetValue)} trigger).`;
  return [head, catalyst, actionAsk(trigger, title) ?? `say "resume ${agent.name.toLowerCase()}" to watch it again.`].filter(Boolean).join(" ");
}

/** Whether an analyst may look for news now: outside quiet hours, past its cooldown and its research interval. */
export function analystDue(agent: Pick<AgentRecord, "lastAlertAt" | "lastCheckedAt">, now: number): boolean {
  if (isQuietHours(now)) return false;
  if (agent.lastAlertAt !== null && now - agent.lastAlertAt < agentTiming.analystCooldownMs) return false;
  return agent.lastCheckedAt === null || now - agent.lastCheckedAt >= agentTiming.analystResearchMs;
}

/** The words an analyst searches on: its symbols, or its own beat ("AI & Crypto"). */
const beatOf = (agent: AgentRecord) =>
  agent.symbols.length ? agent.symbols.map((symbol) => symbol.toLowerCase()).join(" and ") : agent.name.replace(/\s+analyst$/i, "").toLowerCase();

/**
 * The alert an agent sends now, or null. A trigger: its live value at or past its line (below: <=, above: >=), with
 * one catalyst when a lookup has one, and `triggered` so it fires once. An analyst: a new catalyst on its beat, with
 * the first watched price, when due.
 */
export async function evaluateAgent(
  agent: AgentRecord, catalog: Catalog, now: number, lookup?: CatalystLookup,
): Promise<{ alertText: string; triggered: boolean } | null> {
  if (agent.status !== "live") return null;
  if (agent.kind === "trigger") {
    const { trigger } = agent;
    if (!trigger) return null;
    const current = liveTriggerValue(trigger, catalog, now);
    if (current === null) return null;
    const hit = trigger.direction === "below" ? current <= trigger.targetValue : current >= trigger.targetValue;
    if (!hit) return null;
    const subject = trigger.kind === "price" ? trigger.symbol.toLowerCase() : oddsMarket(trigger, catalog, now)?.eventTitle ?? trigger.symbol;
    const catalyst = lookup ? await catalystFor(lookup, subject, now) : null;
    return { alertText: triggerAlert(agent, trigger, current, catalyst, catalog, now), triggered: true };
  }
  if (!lookup || !analystDue(agent, now)) return null;
  const catalyst = await catalystFor(lookup, beatOf(agent), now);
  if (!catalyst || agent.lastAlertText?.includes(catalyst)) return null;
  const priced = agent.symbols.map((symbol) => [symbol, livePrice(symbol, catalog)] as const).find(([, price]) => price !== null);
  const price = priced ? `${priced[0].toLowerCase()}'s at ${usd(priced[1]!)}. ` : "";
  return { alertText: `${agent.name.toLowerCase()} — ${price}${catalyst}`, triggered: false };
}
