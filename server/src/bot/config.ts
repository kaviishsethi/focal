import { fileURLToPath } from "node:url";

const second = 1_000;
const minute = 60 * second;
const hour = 60 * minute;

export const botConfig = {
  databasePath: fileURLToPath(new URL("../../../data/bluff.sqlite", import.meta.url)),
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
  /** A receipt photo is fetched within these, or not read. */
  receipt: {
    maxBytes: 10 * 1024 * 1024,
    timeoutMs: 15 * second,
    /** A HEIC photo's conversion to JPEG (heic.ts). */
    convertTimeoutMs: 20 * second,
  },
  call: {
    /** Calls above $10,000 are taken as typos and asked again. Not a spending limit. */
    typoGuardMicros: 10_000_000_000n,
  },
  recordedPricesLabel: "test prices from dec 2",
  recordedPricesLog: "using recorded test prices from 2026-12-02",
} as const;
