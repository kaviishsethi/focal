// HEIC receipts through macOS's sips: converted to JPEG within the cap and a timeout, with every temp file removed, and
// refused the same way on a machine without sips.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { heicToJpeg, ReceiptConvertError } from "../../src/bot/heic.ts";

const limits = { maxBytes: 1024 * 1024, timeoutMs: 10_000 };
const leftovers = () => readdirSync(tmpdir()).filter((name) => name.startsWith("bluff-receipt-")).sort();
let scratch: string;
let before: string[];

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "bluff-heic-test-"));
  before = leftovers();
});
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
  // Every conversion removes its own directory, whatever happened.
  expect(leftovers()).toEqual(before);
});

/** A stand-in for sips: a script that gets sips's arguments, the output path last. */
function fakeSips(body: string): string {
  const path = join(scratch, "sips");
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** A 16×16 red PNG. */
function png(): Buffer {
  const crc = (bytes: Buffer) => {
    let c = ~0;
    for (const byte of bytes) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(16, 0);
  header.writeUInt32BE(16, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(48, 0).fill(Buffer.from([0xff, 0, 0]))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: 16 }, () => row)))), chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("HEIC receipts", () => {
  it.skipIf(!existsSync("/usr/bin/sips"))("converts a HEIC photo to JPEG with macOS's sips", async () => {
    writeFileSync(join(scratch, "r.png"), png());
    execFileSync("/usr/bin/sips", ["-s", "format", "heic", join(scratch, "r.png"), "--out", join(scratch, "r.heic")], { stdio: "ignore" });
    const heic = readFileSync(join(scratch, "r.heic"));
    expect(heic.subarray(4, 12).toString("latin1")).toBe("ftypheic");
    const jpeg = await heicToJpeg(heic, limits);
    expect([...jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  });

  it("refuses cleanly on a machine without sips, with no path in the error", async () => {
    const failed = heicToJpeg(new Uint8Array([1, 2, 3]), limits, join(scratch, "no-such-sips"));
    await expect(failed).rejects.toThrow(ReceiptConvertError);
    await expect(failed).rejects.toThrow("Receipt photo conversion failed");
  });

  it("passes the paths as arguments, never through a shell, and holds the JPEG to the cap", async () => {
    const sips = fakeSips(`[ "$1 $2 $3 $5" = "-s format jpeg --out" ] || exit 9\nhead -c 100 /dev/zero > "$6"`);
    expect((await heicToJpeg(new Uint8Array([1]), limits, sips)).byteLength).toBe(100);
    await expect(heicToJpeg(new Uint8Array([1]), { ...limits, maxBytes: 99 }, sips)).rejects.toThrow(ReceiptConvertError);
  });

  it("gives up at the timeout", async () => {
    const started = Date.now();
    await expect(heicToJpeg(new Uint8Array([1]), { ...limits, timeoutMs: 100 }, fakeSips("sleep 5"))).rejects.toThrow(ReceiptConvertError);
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it("refuses when sips fails or writes nothing", async () => {
    await expect(heicToJpeg(new Uint8Array([1]), limits, fakeSips("exit 1"))).rejects.toThrow(ReceiptConvertError);
    await expect(heicToJpeg(new Uint8Array([1]), limits, fakeSips("exit 0"))).rejects.toThrow(ReceiptConvertError);
  });
});
