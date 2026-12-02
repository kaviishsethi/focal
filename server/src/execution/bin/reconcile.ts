// `npm run reconcile -w server`: settles what live runs left open (execution/reconcile.ts), on proof
// only. It reads the chain, Jupiter and Privy, and writes nothing but Bluff's own database.
import { DatabaseSync } from "node:sqlite";
import { botConfig } from "../../bot/config.ts";
import { SplitStorage } from "../../split/index.ts";
import { JupiterClient } from "../../venues/jupiter.ts";
import { actionReceipt, createPrivy, findSent, privyOptions } from "../../wallets/privy.ts";
import { ChatIdentities } from "../../wallets/identities.ts";
import { WalletStorage } from "../../wallets/storage.ts";
import { createChain } from "../chain.ts";
import { splitShares } from "../live.ts";
import { reconcile } from "../reconcile.ts";
import { ExecutionStorage } from "../storage.ts";

const rpcUrl = process.env.SOLANA_RPC_URL?.trim();
if (!rpcUrl) {
  console.error("Set SOLANA_RPC_URL");
  process.exit(1);
}
if (!privyOptions()) console.warn("PRIVY_APP_ID and PRIVY_APP_SECRET aren't set, so Privy's records can't be read");
const db = new DatabaseSync(botConfig.databasePath);
const jupiter = new JupiterClient();
try {
  db.exec("PRAGMA busy_timeout = 1000");
  const wallets = new WalletStorage(db);
  const privy = createPrivy();
  const result = await reconcile({
    wallets, execution: new ExecutionStorage(db), shares: splitShares(new SplitStorage(db), new ChatIdentities(db)), chain: createChain(rpcUrl), jupiter,
    findSent: async (id) => (privyOptions() ? findSent(id) : null),
    actionReceipt: async (walletId, actionId) => {
      if (!privy) throw new Error("Privy is not configured");
      return actionReceipt(privy, walletId, actionId);
    },
  });
  console.log(`settled ${result.settled}, proved ${result.proven}, left ${result.left} without proof`);
} finally {
  jupiter.stop();
  db.close();
}
