import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import debug from "debug";
import OpenAI from "openai";
import { readMarkets } from "../reader/markets.ts";
import { readBeliefs } from "../reader/reader.ts";
import { createBot } from "./bot.ts";
import { recordedCatalog } from "./catalog.ts";
import { botConfig } from "./config.ts";
import { telegramAbortController } from "./pacing.ts";
import { BotStorage } from "./storage.ts";

async function run(): Promise<void> {
  // grammY polling debug output can include a failed request URL.
  debug.disable();
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !process.env.OPENAI_API_KEY) {
    console.error("set TELEGRAM_BOT_TOKEN and OPENAI_API_KEY before starting Bluff");
    process.exitCode = 1;
    return;
  }

  mkdirSync(dirname(botConfig.databasePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(botConfig.databasePath);
  try {
    const startup = telegramAbortController();
    const client = new OpenAI({ logLevel: "off", maxRetries: 0 });
    const service = createBot(token, {
      storage: new BotStorage(db),
      catalog: recordedCatalog(),
      readBeliefs: (window, now) => readBeliefs(window, now, { client }),
      readMarkets: async (belief, candidates, now) => {
        const reading = await readMarkets(belief, candidates, now, { client });
        if (reading.dropped) console.warn("market relations dropped", { beliefId: belief.id, count: reading.dropped });
        return reading.relations;
      },
      logger: console,
    });
    let shutdown: Promise<unknown> | undefined;
    const stop = () => {
      if (shutdown) return;
      startup.abort();
      shutdown = Promise.allSettled([service.stop(), service.bot.stop()]);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    try {
      await service.bot.init(startup.signal);
      if (!startup.signal.aborted) await service.bot.start({ allowed_updates: ["message"] });
    } catch {
      if (!startup.signal.aborted) throw new Error("telegram polling failed");
    } finally {
      stop();
      await shutdown;
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  } finally {
    db.close();
  }
}

try {
  await run();
} catch {
  console.error("Bluff bot stopped after a startup or polling failure");
  process.exitCode = 1;
}
