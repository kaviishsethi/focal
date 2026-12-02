import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { botConfig } from "../bot/config.ts";
import { IMessageStorage } from "../imessage/storage.ts";
import { createSetupApi } from "../wallets/api.ts";
import { createPrivy, loadSignerIds } from "../wallets/privy.ts";
import { WalletStorage } from "../wallets/storage.ts";
import { httpConfig } from "./config.ts";
import { createHttpServer } from "./server.ts";

async function run(): Promise<void> {
  const { databasePath } = botConfig;
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA busy_timeout = 1000");
    const privy = createPrivy();
    const ids = loadSignerIds();
    if (!privy || !ids) console.warn("Bluff setup isn't ready: needs PRIVY_APP_ID, PRIVY_APP_SECRET and npm run privy:init");
    const service = createHttpServer({
      storage: new IMessageStorage(db),
      setupApi: createSetupApi({ storage: new WalletStorage(db), privy, ids }),
      webRoot: httpConfig.webRoot,
      onEvent: () => {
        // The bot will register its event handler when iMessage is wired in.
      },
    });
    const stop = () => { void service.close().catch(() => {}); };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    try {
      await new Promise<void>((resolve, reject) => {
        service.server.once("close", resolve);
        service.server.once("error", reject);
        service.server.listen(httpConfig.port, httpConfig.host, () => {
          console.info(`Bluff HTTP listening on ${httpConfig.host}:${httpConfig.port}`);
        });
      });
      await service.close();
    } finally {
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
  console.error("Bluff HTTP stopped after a startup or shutdown failure");
  process.exitCode = 1;
}
