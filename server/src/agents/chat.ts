// A DM's agent commands, answered in focal's voice: make one, list them, pause, resume or delete one by name or symbol.
import { formatPrice } from "../basket/index.ts";
import { MICRO_PER_USD } from "../basket/config.ts";
import type { Catalog } from "../basket/types.ts";
import { agentTiming, levelLabel, liveTriggerValue } from "./evaluate.ts";
import { extractAgentSpec } from "./parse.ts";
import type { AgentCommand } from "./parse.ts";
import { AgentLimitError, maxAgentsPerMember } from "./store.ts";
import type { AgentStore } from "./store.ts";
import type { AgentRecord, AgentTrigger } from "./types.ts";

const usd = (value: number) => formatPrice(BigInt(Math.round(value * Number(MICRO_PER_USD))));
const level = (trigger: AgentTrigger) => (trigger.kind === "price" ? levelLabel(trigger.targetValue) : `${trigger.targetValue}¢`);
const live = (trigger: AgentTrigger, value: number) => (trigger.kind === "price" ? usd(value) : `${value}¢`);

/** "sol below $190", "fed cut odds above 70¢", "news on nvda". */
function watching(agent: AgentRecord): string {
  const { trigger } = agent;
  if (!trigger) return `news on ${agent.symbols.length ? agent.symbols.join(", ").toLowerCase() : agent.name.toLowerCase()}`;
  const subject = trigger.kind === "price" ? trigger.symbol.toLowerCase() : `${trigger.outcome ?? "yes"} odds`;
  return `${subject} ${trigger.direction} ${level(trigger)}`;
}

function created(agent: AgentRecord, catalog: Catalog, now: number): string {
  const name = agent.name.toLowerCase();
  const { trigger } = agent;
  if (!trigger) {
    const hours = agentTiming.analystCooldownMs / 3_600_000;
    return `${name} is live. i'll text you real ${watching(agent)}, at most every ${hours} hours and never overnight.`;
  }
  const current = liveTriggerValue(trigger, catalog, now);
  const subject = trigger.kind === "price" ? `${trigger.symbol.toLowerCase()}'s` : `${trigger.outcome ?? "yes"} odds are`;
  const currently = current === null ? "" : ` (${live(trigger, current)} now)`;
  const { action } = trigger;
  const confirm = action
    ? `, and you confirm the ${levelLabel(action.amountUsd)} ${action.side}${action.leverage ? ` at ${action.leverage}x` : ""} yourself`
    : "";
  return `${name} is live. i'll text you once ${subject} at or ${trigger.direction} ${level(trigger)}${currently}${confirm}. nothing trades on its own.`;
}

const statusWord = { live: "live", paused: "paused", triggered: "fired" } as const;

/** focal's one-line answer to an agent command from `handle`, after making the change it asks for. */
export function agentChatReply(store: AgentStore, handle: string, command: AgentCommand, catalog: Catalog, now: number): string {
  if (command.kind === "create") {
    try {
      return created(store.create(handle, extractAgentSpec(command.focus, catalog, now), now), catalog, now);
    } catch (error) {
      if (error instanceof AgentLimitError) return `you've got ${maxAgentsPerMember} agents already. delete one first.`;
      throw error;
    }
  }
  if (command.kind === "list") {
    const agents = store.list(handle);
    if (!agents.length) return "no agents watching yet. try: make focal my nvda analyst, or: if sol drops below $190, text me to buy $50.";
    return ["your agents:", ...agents.map((agent) => `${agent.name.toLowerCase()}: ${watching(agent)} (${statusWord[agent.status]})`)].join("\n");
  }
  const agent = store.findByQuery(handle, command.query);
  if (!agent) return `no agent called "${command.query}". say "agents" to see yours.`;
  const name = agent.name.toLowerCase();
  if (command.kind === "delete") {
    store.remove(handle, agent.id);
    return `deleted ${name}.`;
  }
  if (command.kind === "pause") {
    store.setStatus(handle, agent.id, "paused", now);
    return `paused ${name}. say "resume ${name}" to start it again.`;
  }
  store.setStatus(handle, agent.id, "live", now);
  return `${name} is live again.`;
}
