import { botConfig } from "./config.ts";

interface GroupRead {
  pending: number;
  lastMessageAt: number;
  lastReadAt: number;
  timer?: ReturnType<typeof setTimeout>;
  reading?: Promise<void>;
}

export class Cadence {
  readonly groups = new Map<string, GroupRead>();
  readonly read: (groupId: string, now: number) => Promise<void>;
  readonly failed: (groupId: string) => void;
  stopped = false;

  constructor(read: Cadence["read"], failed: Cadence["failed"]) {
    this.read = read;
    this.failed = failed;
  }

  message(groupId: string): void {
    if (this.stopped) return;
    const now = Date.now();
    const group = this.groups.get(groupId) ?? { pending: 0, lastMessageAt: now, lastReadAt: -Infinity };
    this.groups.set(groupId, group);
    group.pending++;
    group.lastMessageAt = now;
    this.schedule(groupId, group);
  }

  private schedule(groupId: string, group: GroupRead): void {
    clearTimeout(group.timer);
    if (this.stopped || group.reading || group.pending === 0) return;

    const { burstSize, lullMs, minimumIntervalMs } = botConfig.read;
    const trigger = group.pending >= burstSize ? group.lastMessageAt : group.lastMessageAt + lullMs;
    const due = Math.max(trigger, group.lastReadAt + minimumIntervalMs);
    const wait = due - Date.now();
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

  async stop(): Promise<void> {
    this.stopped = true;
    for (const group of this.groups.values()) clearTimeout(group.timer);
    await Promise.all([...this.groups.values()].map((group) => group.reading));
  }
}
