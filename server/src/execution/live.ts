// Whether this process moves real money, and the live executor's wiring. Live only when
// BLUFF_LIVE=1 and every piece is there: Privy's app ID and secret, Bluff's authorization key and
// signer IDs from `npm run privy:init`, and SOLANA_RPC_URL. Otherwise paper mode, with a note
// naming what's missing, never a value.
import type { DatabaseSync } from "node:sqlite";
import type { Basket } from "../basket/index.ts";
import type { SplitStorage } from "../split/index.ts";
import type { ChatIdentities } from "../wallets/identities.ts";
import { actionReceipt, findSent } from "../wallets/privy.ts";
import type { PrivySdk, SignerIds } from "../wallets/privy.ts";
import { createSigner } from "../wallets/sign.ts";
import type { WalletStorage } from "../wallets/storage.ts";
import { createChain } from "./chain.ts";
import { jupiterSwapApi } from "./gas.ts";
import type { JupiterTrading } from "./jupiter.ts";
import { phoenixApi } from "./phoenix.ts";
import { reconcile } from "./reconcile.ts";
import type { Shares } from "./reconcile.ts";
import { LiveExecutor } from "./run.ts";
import type { Quotes } from "./run.ts";
import { ExecutionStorage } from "./storage.ts";

export type LiveChoice =
  | { live: true; privy: PrivySdk; authorizationKey: string; rpcUrl: string }
  /** missing: what to set, or null when BLUFF_LIVE isn't asked for at all. */
  | { live: false; missing: string | null };

export function chooseExecutor(pieces: {
  env: NodeJS.ProcessEnv;
  privy: PrivySdk | null;
  authorizationKey: string | null;
  ids: SignerIds | null;
}): LiveChoice {
  const { env, privy, authorizationKey, ids } = pieces;
  if (env.BLUFF_LIVE !== "1") return { live: false, missing: null };
  const rpcUrl = env.SOLANA_RPC_URL?.trim();
  const missing = [
    ...privy ? [] : ["PRIVY_APP_ID and PRIVY_APP_SECRET"],
    ...authorizationKey && ids ? [] : ["Bluff's signer (npm run privy:init)"],
    ...rpcUrl ? [] : ["SOLANA_RPC_URL"],
  ];
  if (missing.length || !privy || !authorizationKey || !rpcUrl) return { live: false, missing: missing.join(", ") };
  return { live: true, privy, authorizationKey, rpcUrl };
}

/**
 * The split engine as execution uses it. A share is owed by a chat identity (a Telegram user, an
 * iMessage handle); its member is whoever that identity is bound to on the split's own app.
 */
export function splitShares(splits: SplitStorage, identities: Pick<ChatIdentities, "member">): Shares {
  return {
    request(reference) {
      const request = splits.request(reference);
      if (!request) return undefined;
      const { app } = splits.scopeOf(request.splitId);
      const member = app === "imessage" || app === "telegram" ? identities.member(app, request.memberId) : undefined;
      const { recipient, amount, revision, inChat } = request;
      return { member, recipient, amount, revision, inChat, ambiguous: request.ambiguousAt !== null };
    },
    isCurrentShare: (reference, revision) => splits.isCurrentShare(reference, revision),
    markPaid: (reference, at) => splits.markPaid(reference, at),
    settlePayment: (reference, confirmationId, outcome, at) => splits.settlePayment(reference, confirmationId, outcome, at),
  };
}

export function createLiveExecution(options: {
  db: DatabaseSync;
  wallets: WalletStorage;
  /** The split engine and chat identities, on the same connection as `db`. */
  splits: SplitStorage;
  identities: Pick<ChatIdentities, "member">;
  basket(offerId: string): Basket | undefined;
  jupiter: JupiterTrading;
  quotes: Quotes;
  choice: Extract<LiveChoice, { live: true }>;
  logger?: Pick<Console, "info" | "warn">;
}) {
  const { db, wallets, splits, identities, basket, jupiter, quotes, choice, logger = console } = options;
  const execution = new ExecutionStorage(db);
  const shares = splitShares(splits, identities);
  const chain = createChain(choice.rpcUrl);
  const signer = createSigner({ storage: wallets, privy: choice.privy, authorizationKey: choice.authorizationKey, logger });
  const privy = {
    findSent: (id: string) => findSent(id),
    actionReceipt: (walletId: string, actionId: string) => actionReceipt(choice.privy, walletId, actionId),
  };
  const executor = new LiveExecutor({
    db, wallets, execution, shares, basket, signer, chain, phoenix: phoenixApi(), jupiter, swap: jupiterSwapApi(), quotes, logger, ...privy,
  });
  return {
    executor,
    reconcile: () => reconcile({ wallets, execution, shares, chain, jupiter, logger, ...privy }),
  };
}
