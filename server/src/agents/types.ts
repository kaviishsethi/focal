// A member's agents ("make focal my nvda analyst", "if sol drops below $190, text me to buy $50"): an analyst beat that
// texts real news on what it watches, or a one-shot trigger that texts when a live price or event odds cross a line.
// An agent never trades: a trigger's action is only what its alert asks the member to confirm themselves.

export interface AgentTrigger {
  kind: "price" | "odds";
  /** A perp or spot symbol for a price, or an event's marketId (a normalized query when none matched) for odds. */
  symbol: string;
  direction: "above" | "below";
  /** USD for a price, cents (1..99) for odds. */
  targetValue: number;
  /** For odds: which side's price is watched, "yes" by default. */
  outcome?: "yes" | "no";
  /** What the member said they'd do when it fires. The alert asks them to confirm it; nothing executes on its own. */
  action?: { side: "buy" | "long" | "short" | "yes" | "no"; amountUsd: number; leverage?: number };
}

export type AgentKind = "analyst" | "trigger";
export type AgentStatus = "live" | "paused" | "triggered";

/** What a member's words make: the name, the beat, what it watches and its trigger (null for an analyst). */
export interface AgentSpec {
  name: string;
  focus: string;
  kind: AgentKind;
  symbols: string[];
  trigger: AgentTrigger | null;
}

export interface AgentRecord extends AgentSpec {
  id: string;
  /** The owning member's handle (their phone): every read and change is scoped by it. */
  handle: string;
  status: AgentStatus;
  lastCheckedAt: number | null;
  lastAlertAt: number | null;
  lastAlertText: string | null;
  createdAt: number;
}

// The JSON contract for /api/dashboard/agents: change it together with the web's copy.
export interface DashboardAgentTrigger extends AgentTrigger {
  /** The live value it's compared against (USD or cents), null when none is priced right now. */
  currentValue: number | null;
}

export interface DashboardAgent {
  id: string;
  name: string;
  focus: string;
  kind: AgentKind;
  symbols: string[];
  status: AgentStatus;
  trigger: DashboardAgentTrigger | null;
  lastCheckedAt: number | null;
  lastAlertAt: number | null;
  lastAlertText: string | null;
  createdAt: number;
}
