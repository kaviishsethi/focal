// A member's agents, one row each in focal's own database. Every member-facing read and change takes the owner's
// handle, so one member never sees or changes another's; the runner alone reads across members (listLive).
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { findAsset } from "../basket/instruments.ts";
import type { AgentRecord, AgentSpec, AgentStatus, AgentTrigger } from "./types.ts";

/** Agents one member can keep at once. */
export const maxAgentsPerMember = 10;

/** A create past maxAgentsPerMember. */
export class AgentLimitError extends Error {
  constructor() {
    super(`at most ${maxAgentsPerMember} agents`);
    this.name = "AgentLimitError";
  }
}

const statuses: readonly AgentStatus[] = ["live", "paused", "triggered"];

function toRecord(row: Record<string, unknown>): AgentRecord {
  const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  const status = String(row.status) as AgentStatus;
  return {
    id: String(row.id),
    handle: String(row.handle),
    name: String(row.name),
    focus: String(row.focus),
    kind: row.kind === "trigger" ? "trigger" : "analyst",
    symbols: JSON.parse(String(row.symbols_json)) as string[],
    status: statuses.includes(status) ? status : "paused",
    trigger: row.trigger_json === null ? null : JSON.parse(String(row.trigger_json)) as AgentTrigger,
    lastCheckedAt: num(row.last_checked_at),
    lastAlertAt: num(row.last_alert_at),
    lastAlertText: row.last_alert_text === null ? null : String(row.last_alert_text),
    createdAt: Number(row.created_at),
  };
}

const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

export class AgentStore {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS member_agents (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        name TEXT NOT NULL,
        focus TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('analyst', 'trigger')),
        symbols_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('live', 'paused', 'triggered')),
        trigger_json TEXT,
        last_checked_at INTEGER,
        last_alert_at INTEGER,
        last_alert_text TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS member_agents_handle ON member_agents (handle);
    `);
  }

  /** Saves a live agent; throws AgentLimitError when the member already keeps maxAgentsPerMember. */
  create(handle: string, spec: AgentSpec, now: number): AgentRecord {
    const count = Number(this.db.prepare("SELECT COUNT(*) AS n FROM member_agents WHERE handle = ?").get(handle)?.n ?? 0);
    if (count >= maxAgentsPerMember) throw new AgentLimitError();
    const id = randomUUID();
    this.db.prepare(`INSERT INTO member_agents (id, handle, name, focus, kind, symbols_json, status, trigger_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'live', ?, ?)`)
      .run(id, handle, spec.name, spec.focus, spec.kind, JSON.stringify(spec.symbols), spec.trigger ? JSON.stringify(spec.trigger) : null, now);
    return this.get(handle, id)!;
  }

  /** The member's agents, newest first. */
  list(handle: string): AgentRecord[] {
    return this.db.prepare("SELECT * FROM member_agents WHERE handle = ? ORDER BY created_at DESC, rowid DESC").all(handle).map(toRecord);
  }

  /** Every member's live agents, for the runner. */
  listLive(): AgentRecord[] {
    return this.db.prepare("SELECT * FROM member_agents WHERE status = 'live' ORDER BY created_at, rowid").all().map(toRecord);
  }

  get(handle: string, id: string): AgentRecord | undefined {
    const row = this.db.prepare("SELECT * FROM member_agents WHERE handle = ? AND id = ?").get(handle, id);
    return row ? toRecord(row) : undefined;
  }

  /**
   * The member's agent a chat names ("nvda analyst", "sol", "the sol dip watcher"): its exact name, then a symbol it
   * watches, then a name or beat containing the words. The newest wins within a tier.
   */
  findByQuery(handle: string, query: string): AgentRecord | undefined {
    const said = plain(query).replace(/^(?:my|the)\s+/, "");
    const bare = said.replace(/\s+(?:agent|watcher|alert)s?$/, "").replace(/^\$/, "");
    if (!bare) return undefined;
    const symbol = (findAsset(bare) ?? bare).toUpperCase();
    const agents = this.list(handle);
    const tiers: ((agent: AgentRecord) => boolean)[] = [
      (agent) => agent.id === query.trim(),
      (agent) => plain(agent.name) === said || plain(agent.name) === bare,
      (agent) => agent.symbols.includes(symbol) || agent.trigger?.symbol.toUpperCase() === symbol,
      (agent) => plain(agent.name).includes(bare),
      (agent) => plain(agent.focus).includes(bare),
    ];
    for (const matches of tiers) {
      const found = agents.find(matches);
      if (found) return found;
    }
    return undefined;
  }

  /** Sets the member's agent live, paused or triggered; undefined when it isn't theirs. */
  setStatus(handle: string, id: string, status: AgentStatus, _now: number): AgentRecord | undefined {
    this.db.prepare("UPDATE member_agents SET status = ? WHERE handle = ? AND id = ?").run(status, handle, id);
    return this.get(handle, id);
  }

  /** Deletes the member's agent; false when it isn't theirs. */
  remove(handle: string, id: string): boolean {
    return Number(this.db.prepare("DELETE FROM member_agents WHERE handle = ? AND id = ?").run(handle, id).changes) > 0;
  }

  recordCheck(id: string, now: number): void {
    this.db.prepare("UPDATE member_agents SET last_checked_at = ? WHERE id = ?").run(now, id);
  }

  /** Records a sent alert; a fired one-shot trigger is marked triggered so it never fires again until resumed. */
  recordAlert(id: string, text: string, now: number, triggered = false): void {
    this.db.prepare(`UPDATE member_agents SET last_alert_at = ?, last_alert_text = ?,
      status = CASE WHEN ? AND status = 'live' THEN 'triggered' ELSE status END WHERE id = ?`)
      .run(now, text, triggered ? 1 : 0, id);
  }
}
