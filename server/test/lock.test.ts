// The one-process lock `npm run start -w server` takes on its database. Real files in a fresh
// directory; no other process is started except one that has already exited, for a stale PID.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LockHeld, lockDatabase } from "../src/lock.ts";

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bluff-lock-"));
  path = join(dir, "bluff.lock");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the database lock", () => {
  it("refuses a second start while the first holds it, naming the holder's PID", () => {
    const release = lockDatabase(path);
    expect(readFileSync(path, "utf8")).toBe(String(process.pid));
    expect(() => lockDatabase(path)).toThrow(new LockHeld(process.pid));
    expect(() => lockDatabase(path)).toThrow(`another focal is running on this database (pid ${process.pid})`);
    expect(readFileSync(path, "utf8")).toBe(String(process.pid));
    release();
  });

  it.each([
    ["a process that is gone", () => String(spawnSync(process.execPath, ["-e", ""]).pid)],
    ["no PID", () => ""],
  ])("takes over a stale lock holding %s", (_name, holder) => {
    writeFileSync(path, holder());
    const release = lockDatabase(path);
    expect(readFileSync(path, "utf8")).toBe(String(process.pid));
    release();
  });

  it("is released on a clean exit, so the next start takes it", () => {
    lockDatabase(path)();
    expect(existsSync(path)).toBe(false);
    const release = lockDatabase(path);
    expect(existsSync(path)).toBe(true);
    release();
    expect(existsSync(path)).toBe(false);
  });

  it("never removes a lock another start has since taken", () => {
    const release = lockDatabase(path);
    writeFileSync(path, "1");
    release();
    expect(readFileSync(path, "utf8")).toBe("1");
  });
});
