import { join } from "node:path";
import { fileURLToPath } from "node:url";

const second = 1_000;
const minute = 60 * second;
const hour = 60 * minute;
const dataDir = process.env.FOCAL_DATA_DIR?.trim() || fileURLToPath(new URL("../../../data", import.meta.url));

export const botConfig = {
  databasePath: join(dataDir, "focal.sqlite"),
  retentionMs: 48 * hour,
  sweepMs: hour,
  telegramFallbackTimeoutMs: 10 * second,
  read: {
    lullMs: 45 * second,
    burstSize: 15,
    minimumIntervalMs: minute,
    windowMs: 2 * hour,
    windowSize: 30,
  },
  send: {
    minimumDelayMs: 10 * second,
    maximumDelayMs: 40 * second,
    typingTailMs: 8 * second,
    linePauseMs: second,
    maxTextLength: 4_096,
  },
  call: {
    /** Calls above $10,000 are taken as typos and asked again. Not a spending limit. */
    typoGuardMicros: 10_000_000_000n,
    /** A loose bare amount ("200$") gets "say call 200 to back it." only this soon after the card it would be on. */
    hintWindowMs: 15 * minute,
  },
  /** A take's author who isn't set up is sent to setup after their card at most once per group in this long. */
  nudgeGapMs: 24 * hour,
  recordedPricesLabel: "test prices from dec 2",
  recordedPricesLog: "using recorded test prices from 2026-12-02",
} as const;
