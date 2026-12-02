// One Bluff process per database (`npm run start -w server`): a lock file next to it, created
// exclusively, holding the PID. A lock whose process is gone is taken over; one whose process is
// alive refuses the start. `npm run reconcile` and `npm run live:test` settle only on proof, so they
// take no lock and may run alongside.
import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";

export class LockHeld extends Error {
  readonly pid: number;
  constructor(pid: number) {
    super(`another bluff is running on this database (pid ${pid})`);
    this.pid = pid;
  }
}

/** Takes the lock at `path`, or throws LockHeld. Returns its release, which removes it only while it is still ours. */
export function lockDatabase(path: string): () => void {
  // A second pass only after removing a stale lock; finding one again means another start took it meanwhile.
  for (let attempt = 0; ; attempt++) {
    let fd: number;
    try {
      fd = openSync(path, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const holder = holderOf(path);
      if (holder !== undefined && (attempt > 0 || alive(holder))) throw new LockHeld(holder);
      if (attempt > 0) throw error;
      removeIfHeldBy(path, holder);
      continue;
    }
    try {
      writeSync(fd, String(process.pid));
    } finally {
      closeSync(fd);
    }
    return () => removeIfHeldBy(path, process.pid);
  }
}

/** The PID a lock file holds, or undefined when it holds none (it can't be read, or a start stopped before writing it). */
function holderOf(path: string): number | undefined {
  try {
    const text = readFileSync(path, "utf8").trim();
    return /^[1-9]\d*$/.test(text) ? Number(text) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a process with this PID exists. EPERM means it does, under another user. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function removeIfHeldBy(path: string, pid: number | undefined): void {
  if (holderOf(path) !== pid) return;
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
