import { botConfig } from "./config.ts";

interface GroupRead {
  pending: number;
  lastMessageAt: number;
  /** The newest message counted toward a read, by when it came in. */
  newestAt: number;
  lastReadAt: number;
  timer?: ReturnType<typeof setTimeout>;
  reading?: Promise<void>;
}

export class Cadence {
  readonly groups = new Map<string, GroupRead>();
  readonly read: (groupId: string, now: number) => Promise<void>;
  readonly failed: (groupId: string) => void;
  /** The demo sandbox reads every message at once, with no lull or minimum interval. */
  readonly instant: boolean;
  stopped = false;

  constructor(read: Cadence["read"], failed: Cadence["failed"], { instant = false }: { instant?: boolean } = {}) {
    this.read = read;
    this.failed = failed;
    this.instant = instant;
  }

  /** A message to read; `at` is when it came in (a restart's stored backlog came in before now). */
  message(groupId: string, at = Date.now()): void {
    if (this.stopped) return;
    const now = Date.now();
    const group = this.groups.get(groupId) ?? { pending: 0, lastMessageAt: now, newestAt: -Infinity, lastReadAt: -Infinity };
    this.groups.set(groupId, group);
    group.pending++;
    group.lastMessageAt = now;
    group.newestAt = Math.max(group.newestAt, at);
    this.schedule(groupId, group);
  }

  /** `now`: read what's waiting at once, past the lull and the minimum interval. */
  private schedule(groupId: string, group: GroupRead, now = false): void {
    clearTimeout(group.timer);
    if (this.stopped || group.reading || group.pending === 0) return;

    const { burstSize, lullMs, minimumIntervalMs } = botConfig.read;
    const trigger = group.pending >= burstSize ? group.lastMessageAt : group.lastMessageAt + lullMs;
    const due = Math.max(trigger, group.lastReadAt + minimumIntervalMs);
    const wait = this.instant || now ? 0 : due - Date.now();
    if (wait > 0) {
      group.timer = setTimeout(() => this.schedule(groupId, group), wait);
      return;
    }

    const batchSize = group.pending;
    group.pending = 0;
    group.lastReadAt = Date.now();
    let failed = false;
    group.reading = this.read(groupId, group.lastReadAt).catch(() => {
      failed = true;
      this.failed(groupId);
    }).finally(() => {
      const hasNewMessages = group.pending > 0;
      // A failed window stays eligible when the next member message triggers a read.
      if (failed) group.pending += batchSize;
      group.reading = undefined;
      if (hasNewMessages) this.schedule(groupId, group);
    });
  }

  /**
   * Whether a member message that came in at or after `at` (Bluff's clock) is still waiting for a read
   * or being read: until its read is done, nobody knows whether it was a take.
   */
  hasPendingSince(groupId: string, at: number): boolean {
    const group = this.groups.get(groupId);
    return group !== undefined && (group.pending > 0 || group.reading !== undefined) && group.newestAt >= at;
  }

  /**
   * When a message that came in at or after `at` is waiting or being read, reads it now and resolves
   * once that's done: one read, run at once, never a retry. A failed one leaves it waiting (hasPendingSince).
   */
  async settle(groupId: string, at: number): Promise<void> {
    const group = this.groups.get(groupId);
    if (!group || group.newestAt < at) return;
    // A running read may have started before the message came in.
    await group.reading;
    if (group.pending > 0) this.schedule(groupId, group, true);
    await group.reading;
  }

  /** True while a read is running. */
  get busy(): boolean {
    return [...this.groups.values()].some((group) => group.reading !== undefined);
  }

  /**
   * Resolves once no read is running, including any a finished read scheduled for messages that came
   * in meanwhile. A read still waiting out its lull is left to its timer.
   */
  async flush(): Promise<void> {
    for (;;) {
      const reading = [...this.groups.values()].flatMap((group) => (group.reading ? [group.reading] : []));
      if (!reading.length) return;
      await Promise.all(reading);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const group of this.groups.values()) clearTimeout(group.timer);
    await Promise.all([...this.groups.values()].map((group) => group.reading));
  }
}
