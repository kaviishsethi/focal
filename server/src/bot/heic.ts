// HEIC and HEIF receipt photos (an iPhone's default) to JPEG, which the receipt reader takes, with
// macOS's own `sips`. It runs as a child process with no shell, under a timeout, on files in a private
// temp directory that is removed afterwards. Without sips (not a Mac) every photo is refused the same
// way. Every failure is the same error, with no path or output in it.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const heicTypes: ReadonlySet<string> = new Set(["image/heic", "image/heif"]);
const sipsPath = "/usr/bin/sips";

export class ReceiptConvertError extends Error {
  constructor() {
    super("Receipt photo conversion failed");
    this.name = "ReceiptConvertError";
  }
}

export interface ConvertLimits {
  /** The converted JPEG is held to the same cap as a downloaded photo. */
  maxBytes: number;
  timeoutMs: number;
}

function run(file: string, args: readonly string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { shell: false, timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 64 * 1024, windowsHide: true },
      (error) => (error ? reject(error) : resolve()));
  });
}

/** `data` as a JPEG. `sips` is the binary to run, for tests. */
export async function heicToJpeg(data: Uint8Array, { maxBytes, timeoutMs }: ConvertLimits, sips = sipsPath): Promise<Uint8Array> {
  let dir: string | undefined;
  try {
    // mkdtemp makes the directory readable by this user only.
    dir = await mkdtemp(join(tmpdir(), "bluff-receipt-"));
    const input = join(dir, "receipt.heic");
    const output = join(dir, "receipt.jpg");
    await writeFile(input, data, { mode: 0o600, flag: "wx" });
    await run(sips, ["-s", "format", "jpeg", input, "--out", output], timeoutMs);
    if ((await stat(output)).size > maxBytes) throw new ReceiptConvertError();
    return await readFile(output);
  } catch {
    throw new ReceiptConvertError();
  } finally {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
