import { setMaxListeners } from "node:events";
import { botConfig } from "./config.ts";
import type { ChatTransport } from "./transport.ts";

interface GroupSends {
  sentAt: number[];
  tail?: Promise<void>;
}

const timing = botConfig.send;

export type Line = (signal: AbortSignal) => Promise<unknown>;

/**
 * Posts each group's lines one at a time like a person would: a delay, typing first, a short pause
 * between lines, and the transport's rate limit. A failed line stops the rest and is never retried.
 */
export class Pacing {
  readonly transport: Pick<ChatTransport, "typing" | "limits">;
  readonly random: () => number;
  readonly groups = new Map<string, GroupSends>();
  readonly shutdown = new AbortController();
  /** The demo sandbox posts at once: no opening delay, no typing, no pauses. */
  readonly instant: boolean;

  constructor(transport: Pick<ChatTransport, "typing" | "limits">, random: () => number, { instant = false }: { instant?: boolean } = {}) {
    this.transport = transport;
    this.random = random;
    this.instant = instant;
    setMaxListeners(0, this.shutdown.signal);
  }

  get stopped(): boolean {
    return this.shutdown.signal.aborted;
  }

  /**
   * Queues lines for a group. A prompt answer (to a member's call) skips the opening delay and
   * only types briefly first.
   */
  enqueue(
    groupId: string,
    topicId: number | undefined,
    lines: readonly Line[],
    failed: (error: unknown) => void,
    { prompt = false }: { prompt?: boolean } = {},
  ): Promise<void> {
    const group = this.groups.get(groupId) ?? { sentAt: [] };
    this.groups.set(groupId, group);
    const signal = this.shutdown.signal;
    const { messages, windowMs } = this.transport.limits;
    const task = (group.tail ?? Promise.resolve()).then(async () => {
      for (const [index, send] of lines.entries()) {
        signal.throwIfAborted();
        const now = Date.now();
        group.sentAt = group.sentAt.filter((at) => at > now - windowMs);
        if (group.sentAt.length >= messages) {
          await this.wait(group.sentAt[0]! + windowMs - now);
          group.sentAt.shift();
        }

        if (index === 0 && !prompt) {
          const delay = timing.minimumDelayMs
            + Math.floor(this.random() * (timing.maximumDelayMs - timing.minimumDelayMs + 1));
          await this.wait(delay - timing.typingTailMs);
          await this.typeFor(groupId, topicId, timing.typingTailMs);
        } else {
          await this.typeFor(groupId, topicId, timing.linePauseMs);
        }

        signal.throwIfAborted();
        try {
          await send(signal);
        } finally {
          group.sentAt.push(Date.now());
        }
      }
    }).catch(failed).finally(() => {
      if (group.tail === task) group.tail = undefined;
    });
    group.tail = task;
    return task;
  }

  private async typeFor(groupId: string, topicId: number | undefined, duration: number): Promise<void> {
    if (this.instant) return;
    const deadline = Date.now() + duration;
    const signal = this.shutdown.signal;
    while (Date.now() < deadline) {
      const nextRefresh = Math.min(Date.now() + this.transport.limits.typingRefreshMs, deadline);
      try {
        await this.transport.typing(groupId, topicId, signal);
      } catch {
        signal.throwIfAborted();
      }
      await this.wait(Math.max(0, nextRefresh - Date.now()));
    }
  }

  private wait(ms: number): Promise<void> {
    const signal = this.shutdown.signal;
    signal.throwIfAborted();
    if (this.instant) ms = 0;
    return new Promise((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      }, ms);
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  /** True while any group has lines queued or posting. */
  get busy(): boolean {
    return [...this.groups.values()].some((group) => group.tail !== undefined);
  }

  /** Resolves once every group's queued lines are posted (or failed), including lines queued meanwhile. */
  async flush(): Promise<void> {
    for (;;) {
      const tails = [...this.groups.values()].flatMap((group) => (group.tail ? [group.tail] : []));
      if (!tails.length) return;
      await Promise.all(tails);
    }
  }

  async stop(): Promise<void> {
    this.shutdown.abort();
    await Promise.all([...this.groups.values()].map((group) => group.tail));
  }
}
