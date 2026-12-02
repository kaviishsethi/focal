// Processes the iMessage (messages.dev) webhook events the HTTP server stored before answering 200: in order per chat,
// each marked done once handled, transient failures retried with backoff, and anything left over
// from before a restart finished on start. The handler must be idempotent by event ID.
import type { ChatEvent } from "./events.ts";
import type { IMessageStorage } from "./storage.ts";

const retryBaseMs = 1_000;
const maxAttempts = 6;
const pruneEveryMs = 60 * 60_000;

export class IMessageInbox {
  private readonly storage: IMessageStorage;
  private readonly handle: (event: ChatEvent, eventId: string) => Promise<void>;
  private readonly logger: Pick<Console, "warn">;
  private readonly running = new Map<string, Promise<void>>();
  private wake?: { at: number; timer: ReturnType<typeof setTimeout> };
  private pruneTimer?: ReturnType<typeof setInterval>;
  private stopped = false;

  constructor(
    storage: IMessageStorage,
    handle: (event: ChatEvent, eventId: string) => Promise<void>,
    logger: Pick<Console, "warn"> = console,
  ) {
    this.storage = storage;
    this.handle = handle;
    this.logger = logger;
  }

  /** Finishes whatever was left before a restart, and prunes old events now and hourly. */
  start(): void {
    const prune = () => {
      try {
        this.storage.pruneInbox(Date.now());
      } catch {
        this.logger.warn("iMessage inbox prune failed");
      }
    };
    prune();
    this.pruneTimer = setInterval(prune, pruneEveryMs);
    this.kick();
  }

  /** Starts every chat that has an event due and isn't already being worked. */
  kick(): void {
    if (this.stopped) return;
    const now = Date.now();
    for (const { chatId, nextAt } of this.storage.pendingChats()) {
      if (this.running.has(chatId)) continue;
      if (nextAt > now) {
        this.later(nextAt - now);
        continue;
      }
      const work = this.drain(chatId).finally(() => this.running.delete(chatId));
      this.running.set(chatId, work);
    }
  }

  private async drain(chatId: string): Promise<void> {
    for (let next = this.storage.nextEvent(chatId); next && !this.stopped; next = this.storage.nextEvent(chatId)) {
      const now = Date.now();
      if (next.nextAt > now) {
        this.later(next.nextAt - now);
        return;
      }
      try {
        await this.handle(next.event, next.eventId);
        this.storage.finishEvent(next.seq, "done", Date.now());
      } catch {
        const attempts = next.attempts + 1;
        if (attempts >= maxAttempts) {
          this.logger.warn("iMessage event failed for good", { eventId: next.eventId });
          this.storage.finishEvent(next.seq, "failed", Date.now());
          continue;
        }
        this.logger.warn("iMessage event failed, will retry", { eventId: next.eventId, attempts });
        const delay = retryBaseMs * 2 ** (attempts - 1);
        this.storage.retryEvent(next.seq, attempts, Date.now() + delay);
        this.later(delay);
        return;
      }
    }
  }

  /** One timer, for the earliest event due. */
  private later(ms: number): void {
    const at = Date.now() + ms;
    if (this.wake && this.wake.at <= at) return;
    clearTimeout(this.wake?.timer);
    this.wake = { at, timer: setTimeout(() => {
      this.wake = undefined;
      this.kick();
    }, ms) };
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.pruneTimer);
    clearTimeout(this.wake?.timer);
    await Promise.all(this.running.values());
  }
}
