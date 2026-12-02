import { setMaxListeners } from "node:events";
import type { Api } from "grammy";
import { botConfig } from "./config.ts";

interface GroupSends {
  sentAt: number[];
  tail?: Promise<void>;
}

const timing = botConfig.send;
export type TelegramSignal = NonNullable<Parameters<Api["sendChatAction"]>[3]>;

export function telegramAbortController() {
  const controller = new AbortController();
  // grammY's Node types use a polyfill, but its HTTP client also accepts Node's native signal.
  return {
    signal: controller.signal as AbortSignal & TelegramSignal,
    abort: () => controller.abort(),
  };
}

export class Pacing {
  readonly api: Api;
  readonly random: () => number;
  readonly groups = new Map<string, GroupSends>();
  readonly shutdown = telegramAbortController();

  constructor(api: Api, random: () => number) {
    this.api = api;
    this.random = random;
    setMaxListeners(0, this.shutdown.signal);
  }

  get stopped(): boolean {
    return this.shutdown.signal.aborted;
  }

  enqueue(
    groupId: string,
    topicId: number | undefined,
    lines: readonly ((signal: TelegramSignal) => Promise<unknown>)[],
    failed: () => void,
  ): Promise<void> {
    const group = this.groups.get(groupId) ?? { sentAt: [] };
    this.groups.set(groupId, group);
    const signal = this.shutdown.signal;
    const task = (group.tail ?? Promise.resolve()).then(async () => {
      for (const [index, send] of lines.entries()) {
        signal.throwIfAborted();
        const now = Date.now();
        group.sentAt = group.sentAt.filter((at) => at > now - timing.rateWindowMs);
        if (group.sentAt.length >= timing.messagesPerMinute) {
          await this.wait(group.sentAt[0]! + timing.rateWindowMs - now);
          group.sentAt.shift();
        }

        if (index === 0) {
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
    const deadline = Date.now() + duration;
    const signal = this.shutdown.signal;
    while (Date.now() < deadline) {
      const nextRefresh = Math.min(Date.now() + timing.typingRefreshMs, deadline);
      try {
        await this.api.sendChatAction(groupId, "typing", { message_thread_id: topicId }, signal);
      } catch {
        signal.throwIfAborted();
      }
      await this.wait(Math.max(0, nextRefresh - Date.now()));
    }
  }

  private wait(ms: number): Promise<void> {
    const signal = this.shutdown.signal;
    signal.throwIfAborted();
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

  async stop(): Promise<void> {
    this.shutdown.abort();
    await Promise.all([...this.groups.values()].map((group) => group.tail));
  }
}
