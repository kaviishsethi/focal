// focal's Privy client: the app ID and secret come from env, the authorization key from
// data/keys/. Nothing here logs a key, a token or a transaction.
import { readFileSync } from "node:fs";
import { PrivyClient } from "@privy-io/node";
import { z } from "zod";
import { phoneHandle } from "../imessage/handle.ts";
import { walletConfig } from "./config.ts";
import type { MemberWallet, SignerState, WalletStorage } from "./storage.ts";

/** The part of `PrivyClient` focal uses, so tests can stand in for it. */
export interface PrivySdk {
  utils(): { auth(): { verifyAccessToken(token: string): PromiseLike<{ user_id: string }> } };
  users(): { _get(userId: string): PromiseLike<{ linked_accounts: readonly unknown[] }> };
  wallets(): {
    get(walletId: string): PromiseLike<{
      additional_signers: readonly { signer_id: string; override_policy_ids?: readonly string[] }[];
    }>;
    balance: {
      get(walletId: string, query: { asset: "usdc"; chain: "solana" }): PromiseLike<{
        balances: readonly { asset: string; chain: string; raw_value: string; raw_value_decimals: number }[];
      }>;
    };
    solana(): {
      signAndSendTransaction(walletId: string, input: Authorized & {
        caip2: `${string}:${string}`;
        transaction: string;
        sponsor: boolean;
        reference_id: string;
      }): PromiseLike<{ hash: string }>;
      // No caip2 and no sponsor: Privy's signTransaction takes neither.
      signTransaction(walletId: string, input: Authorized & { transaction: string }): PromiseLike<{ signed_transaction: string }>;
    };
    /** Privy's wallet actions; a swap is one. */
    actions: {
      get(actionId: string, params: { wallet_id: string; include?: "steps" }): PromiseLike<{
        status: string;
        steps?: readonly { type: string; status?: string; transaction_signature?: string | null }[];
      }>;
    };
    swaps(): {
      execute(walletId: string, input: Authorized & {
        source: { caip2: string; asset_address: string };
        destination: { asset_address: string };
        base_amount: string;
        amount_type: "exact_input";
        slippage_bps: number;
        reference_id: string;
      }): PromiseLike<{ id: string }>;
    };
  };
}

interface Authorized {
  idempotency_key: string;
  authorization_context: { authorization_private_keys: string[] };
}

/** The Privy client options. No automatic retries: a retried send could move money twice. */
export function privyOptions(env: NodeJS.ProcessEnv = process.env) {
  const appId = env.PRIVY_APP_ID;
  const appSecret = env.PRIVY_APP_SECRET;
  if (!appId || !appSecret) return null;
  return { appId, appSecret, maxRetries: 0 };
}

export function createPrivy(env: NodeJS.ProcessEnv = process.env): PrivySdk | null {
  const options = privyOptions(env);
  return options ? new PrivyClient(options) : null;
}

/** What Privy recorded for a signAndSendTransaction under one reference ID. */
export interface SentRecord {
  hash: string | null;
  /** broadcasted, confirmed, finalized, execution_reverted, failed, replaced, provider_error or pending. */
  status: string;
}

const sentRecords = z.object({
  transactions: z.array(z.object({ transaction_hash: z.string().nullable(), status: z.string() })),
});

/**
 * Privy's record of the transaction sent under `referenceId` (GET /v1/transactions, which the Node
 * SDK doesn't wrap), or null when Privy has none. Throws when Privy can't say.
 */
export async function findSent(
  referenceId: string, env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch,
): Promise<SentRecord | null> {
  const options = privyOptions(env);
  if (!options) throw new Error("Privy is not configured");
  const response = await fetchImpl(`https://api.privy.io/v1/transactions?reference_id=${encodeURIComponent(referenceId)}`, {
    headers: {
      authorization: `Basic ${Buffer.from(`${options.appId}:${options.appSecret}`).toString("base64")}`,
      "privy-app-id": options.appId,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Privy transactions lookup failed with ${response.status}`);
  const [found] = sentRecords.parse(await response.json()).transactions;
  return found ? { hash: found.transaction_hash, status: found.status } : null;
}

/**
 * Privy's receipt for a wallet action (its Swap): the action's status and the Solana signatures its
 * steps broadcast. Throws when Privy can't say.
 */
export async function actionReceipt(privy: PrivySdk, walletId: string, actionId: string): Promise<{ status: string; signatures: string[] }> {
  const action = await privy.wallets().actions.get(actionId, { wallet_id: walletId, include: "steps" });
  const signatures = (action.steps ?? []).flatMap((step) =>
    step.type === "svm_transaction" && typeof step.transaction_signature === "string" ? [step.transaction_signature] : []);
  return { status: action.status, signatures };
}

export interface SignerIds {
  keyQuorumId: string;
  policyId: string;
}

/** privy.json as `privy:init` writes it: the key quorum first, then the policy once it exists. */
const signerIdsFile = z.object({ keyQuorumId: z.string().min(1), policyId: z.string().min(1).optional() });
export type SignerIdsFile = z.infer<typeof signerIdsFile>;

/** privy.json as it stands, or null when `npm run privy:init` hasn't registered a key quorum yet. */
export function readSignerIdsFile(path: string = walletConfig.signerIdsPath): SignerIdsFile | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return signerIdsFile.parse(JSON.parse(text));
}

/** focal's key quorum and policy IDs, from env or privy.json, or null until `npm run privy:init` has finished. */
export function loadSignerIds(path?: string, env: NodeJS.ProcessEnv = process.env): SignerIds | null {
  if (path === undefined) {
    const keyQuorumId = env.PRIVY_KEY_QUORUM_ID?.trim();
    const policyId = env.PRIVY_POLICY_ID?.trim();
    if (keyQuorumId && policyId) return { keyQuorumId, policyId };
  }
  const ids = readSignerIdsFile(path ?? walletConfig.signerIdsPath);
  return ids?.policyId ? { keyQuorumId: ids.keyQuorumId, policyId: ids.policyId } : null;
}

/**
 * focal's signer IDs at startup: null, with a warning saying why, when the file is unreadable or
 * malformed, the way a missing authorization key leaves the server in paper mode. Never its contents.
 */
export function signerIdsAtStartup(
  path?: string,
  warn: (line: string) => void = console.warn,
  env: NodeJS.ProcessEnv = process.env,
): SignerIds | null {
  try {
    return loadSignerIds(path, env);
  } catch {
    warn("focal's signer IDs file is unreadable or malformed; run npm run privy:init again");
    return null;
  }
}

/** The authorization key as the SDK takes it: base64 PKCS#8 without the PEM lines. */
export function loadAuthorizationKey(path?: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (path === undefined) {
    const fromEnv = env.PRIVY_AUTHORIZATION_PRIVATE_KEY?.trim();
    if (fromEnv) {
      if (fromEnv.includes("-----BEGIN PRIVATE KEY-----")) {
        const body = /-----BEGIN PRIVATE KEY-----([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----/.exec(fromEnv)?.[1];
        if (!body) throw new Error("PRIVY_AUTHORIZATION_PRIVATE_KEY is not a PKCS#8 PEM");
        return body.replace(/\s/g, "");
      }
      const compact = fromEnv.replace(/\s/g, "");
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
        throw new Error("PRIVY_AUTHORIZATION_PRIVATE_KEY is not valid base64 or PKCS#8 PEM");
      }
      return compact;
    }
  }
  let pem: string;
  try {
    pem = readFileSync(path ?? walletConfig.authorizationKeyPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const body = /-----BEGIN PRIVATE KEY-----([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----/.exec(pem)?.[1];
  if (!body) throw new Error("The Privy authorization key file is not a PKCS#8 PEM");
  return body.replace(/\s/g, "");
}

const phoneAccount = z.object({ type: z.literal("phone"), phoneNumber: z.string().optional(), number: z.string().optional() });
const embeddedSolana = z.object({
  type: z.literal("wallet"),
  chain_type: z.literal("solana"),
  wallet_client_type: z.literal("privy"),
  connector_type: z.literal("embedded"),
  id: z.string().min(1),
  address: z.string().min(32),
  wallet_index: z.number().optional(),
  imported: z.boolean().optional(),
});

export interface PrivyWallet {
  id: string;
  address: string;
  imported: boolean;
}

export interface Identity {
  privyUserId: string;
  /** The verified phone number in E.164 form: the member's iMessage handle. */
  handle: string | null;
  wallet: { id: string; address: string } | null;
  /** Every Privy-managed embedded Solana wallet on this account (created or imported). */
  wallets?: readonly PrivyWallet[];
}

/** Privy shows numbers like "+1 4155552671"; the handle is the E.164 form. */
export function e164(number: string): string | null {
  const compact = number.replace(/[\s().-]/g, "");
  return phoneHandle.safeParse(compact).success ? compact : null;
}

export async function identify(privy: PrivySdk, accessToken: string): Promise<Identity | null> {
  let userId: string;
  try {
    ({ user_id: userId } = await privy.utils().auth().verifyAccessToken(accessToken));
  } catch {
    return null;
  }
  return verifiedPrivyProfile(privy, userId);
}

/** Current profile for a server-known Privy user ID. Uses the same phone and wallet rules as session auth. */
export async function verifiedPrivyProfile(privy: PrivySdk, userId: string): Promise<Identity> {
  const { linked_accounts: accounts } = await privy.users()._get(userId);
  const phone = accounts.map((a) => phoneAccount.safeParse(a)).find((p) => p.success)?.data;
  const number = phone?.phoneNumber ?? phone?.number;
  const wallets = accounts.flatMap((a) => {
    const parsed = embeddedSolana.safeParse(a);
    return parsed.success ? [parsed.data] : [];
  }).sort((a, b) => Number(Boolean(a.imported)) - Number(Boolean(b.imported)) || (a.wallet_index ?? 0) - (b.wallet_index ?? 0));
  const refs: PrivyWallet[] = wallets.map((w) => ({ id: w.id, address: w.address, imported: Boolean(w.imported) }));
  const wallet = refs[0];
  return {
    privyUserId: userId,
    handle: number ? e164(number) : null,
    wallet: wallet ? { id: wallet.id, address: wallet.address } : null,
    wallets: refs,
  };
}

/** Resolve the same embedded (or imported) wallet recorded during focal setup. */
export async function verifiedMemberWallet(privy: PrivySdk, storage: WalletStorage, handle: string): Promise<MemberWallet | null> {
  const stored = storage.member(handle);
  if (!stored) return null;
  const profile = await verifiedPrivyProfile(privy, stored.privyUserId);
  const current = storage.member(handle);
  const available = profile.wallets ?? (profile.wallet ? [{ ...profile.wallet, imported: false }] : []);
  const matched = current ? available.some((w) => w.id === current.walletId && w.address === current.address) : false;
  return profile.handle === handle && current?.privyUserId === profile.privyUserId && matched ? current : null;
}

/**
 * Whether the wallet carries focal's signer under exactly focal's one policy. Any entry for our key
 * quorum with another policy set, or none (which Privy treats as unlimited), is a mismatch.
 */
export async function verifySigner(privy: PrivySdk, ids: SignerIds, walletId: string): Promise<SignerState> {
  const { additional_signers: signers } = await privy.wallets().get(walletId);
  const ours = signers.filter((s) => s.signer_id === ids.keyQuorumId);
  if (ours.length === 0) return "none";
  const exact = ours.every((s) => s.override_policy_ids?.length === 1 && s.override_policy_ids[0] === ids.policyId);
  return exact ? "active" : "mismatch";
}

/** The wallet's USDC on Solana in micro-USD, from Privy's balance API, or null if Privy can't say. */
export async function usdcBalance(privy: PrivySdk, walletId: string): Promise<bigint | null> {
  try {
    const { balances } = await privy.wallets().balance.get(walletId, { asset: "usdc", chain: "solana" });
    const usdc = balances.find((b) => b.asset === "usdc" && b.chain === "solana");
    if (!usdc) return 0n;
    if (usdc.raw_value_decimals !== 6 || !/^\d+$/.test(usdc.raw_value)) return null;
    return BigInt(usdc.raw_value);
  } catch {
    return null;
  }
}
