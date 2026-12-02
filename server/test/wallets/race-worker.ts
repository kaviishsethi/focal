// One side of the reserve race: its own connection to the shared DB file, released by the test at
// the same moment as every other worker.
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { WalletStorage } from "../../src/wallets/storage.ts";

const { path, confirmationId, amount, at, gate } = workerData as {
  path: string; confirmationId: number; amount: string; at: number; gate: SharedArrayBuffer;
};
const db = new DatabaseSync(path);
db.exec("PRAGMA busy_timeout = 10000");
const storage = new WalletStorage(db);
parentPort!.postMessage("ready");
Atomics.wait(new Int32Array(gate), 0, 0);
const result = storage.reserve(confirmationId, BigInt(amount), at);
db.close();
parentPort!.postMessage(result.ok ? "ok" : result.reason);
