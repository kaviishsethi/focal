// Every live agent, checked once per poll, one tick at a time: a fired trigger or a fresh analyst catalyst is texted to
// its member's DM, recorded, and a fired trigger is marked triggered so it texts once. The runner sends words only:
// it has no executor, so nothing it does can trade.
import { config } from "../basket/config.ts";
import type { Catalog } from "../basket/types.ts";
import type { CatalystLookup } from "../bot/lookup.ts";
import { analystDue, evaluateAgent } from "./evaluate.ts";
import type { AgentStore } from "./store.ts";

/** After an alert that couldn't be sent (iMessage off or down), the agent waits this long before it's checked again. */
const sendRetryMs = 15 * 60_000;

export interface AgentRunnerDeps {
  store: AgentStore;
  catalog: { forTime(now: number): Catalog };
  lookup?: CatalystLookup;
  /** Texts the member's DM; resolves to whether it was posted. `link` is sent after it, on its own line. */
  sendDm: (handle: string, text: string, link?: string) => Promise<boolean>;
  /** Where a fired trigger's action is confirmed by the member themselves. */
  dashboardUrl?: string;
  /** Optional wallet check so unfunded/orphaned agents never burn hourly web_search calls in production. */
  hasActiveWallet?: (handle: string) => boolean;
  pollMs?: number;
  now?: () => number;
  logger?: Pick<Console, "warn">;
}

export function createAgentRunner({
  store, catalog, lookup, sendDm, dashboardUrl, hasActiveWallet, pollMs = 60_000, now = Date.now, logger = console,
}: AgentRunnerDeps) {
  let running: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  /** Agents whose last alert didn't send, by when they may be checked again (this process only). */
  const retryAt = new Map<string, number>();

  async function check(): Promise<void> {
    const at = now();
    const market = catalog.forTime(at);
    // Stale prices never fire a trigger.
    if (at - market.asOf > config.maxCatalogAgeMs) return;
    for (const agent of store.listLive()) {
      if (stopped) return;
      if (hasActiveWallet && !hasActiveWallet(agent.handle)) continue;
      // An analyst not yet due is skipped outright, so its last check is its last lookup.
      if (agent.kind === "analyst" && (!lookup || !analystDue(agent, at))) continue;
      if ((retryAt.get(agent.id) ?? 0) > at) continue;
      try {
        const alert = await evaluateAgent(agent, market, at, lookup);
        store.recordCheck(agent.id, at);
        // Paused or deleted while it looked: say nothing.
        if (!alert || stopped || store.get(agent.handle, agent.id)?.status !== "live") continue;
        const link = alert.triggered && agent.trigger?.action ? dashboardUrl : undefined;
        if (await sendDm(agent.handle, alert.alertText, link)) {
          retryAt.delete(agent.id);
          store.recordAlert(agent.id, alert.alertText, at, alert.triggered);
        } else {
          retryAt.set(agent.id, at + sendRetryMs);
          logger.warn("agent alert not sent", { agentId: agent.id });
        }
      } catch {
        logger.warn("agent check failed", { agentId: agent.id });
      }
    }
  }

  /** One pass over every live agent; a tick while one runs waits on that one. */
  function tick(): Promise<void> {
    running ??= check().finally(() => {
      running = undefined;
    });
    return running;
  }

  return {
    tick,
    start(): void {
      if (timer || stopped) return;
      timer = setInterval(() => void tick(), pollMs);
      timer.unref();
    },
    async stop(): Promise<void> {
      stopped = true;
      clearInterval(timer);
      timer = undefined;
      await running;
    },
  };
}

export type AgentRunner = ReturnType<typeof createAgentRunner>;
