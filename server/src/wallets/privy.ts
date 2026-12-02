// Bluff's Privy client: the app ID and secret come from env, the authorization key from
// data/keys/. Nothing here logs a key, a token or a transaction.
import { readFileSync } from "node:fs";
import { PrivyClient } from "@privy-io/node";
import { z } from "zod";
import { phoneHandle } from "../imessage/handle.ts";
import { walletConfig } from "./config.ts";
import type { SignerState } from "./storage.ts";

/** The part of `PrivyClient` Bluff uses, so tests can stand in for it. */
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
      signAndSendTransaction(walletId: string, input: SignInput & { sponsor: boolean }): PromiseLike<{ hash: string }>;
      signTransaction(walletId: string, input: SignInput): PromiseLike<{ signed_transaction: string }>;
    };
  };
}

interface SignInput {
  caip2: `${string}:${string}`;
  transaction: string;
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

/** Bluff's key quorum and policy IDs, or null until `npm run privy:init` has finished. */
export function loadSignerIds(path: string = walletConfig.signerIdsPath): SignerIds | null {
  const ids = readSignerIdsFile(path);
  return ids?.policyId ? { keyQuorumId: ids.keyQuorumId, policyId: ids.policyId } : null;
}

/** The authorization key as the SDK takes it: base64 PKCS#8 without the PEM lines. */
export function loadAuthorizationKey(path: string = walletConfig.authorizationKeyPath): string | null {
  let pem: string;
  try {
    pem = readFileSync(path, "utf8");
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
});

export interface Identity {
  privyUserId: string;
  /** The verified phone number in E.164 form: the member's iMessage handle. */
  handle: string | null;
  wallet: { id: string; address: string } | null;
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
  const { linked_accounts: accounts } = await privy.users()._get(userId);
  const phone = accounts.map((a) => phoneAccount.safeParse(a)).find((p) => p.success)?.data;
  const number = phone?.phoneNumber ?? phone?.number;
  const wallets = accounts.flatMap((a) => {
    const parsed = embeddedSolana.safeParse(a);
    return parsed.success ? [parsed.data] : [];
  }).sort((a, b) => (a.wallet_index ?? 0) - (b.wallet_index ?? 0));
  const wallet = wallets[0];
  return {
    privyUserId: userId,
    handle: number ? e164(number) : null,
    wallet: wallet ? { id: wallet.id, address: wallet.address } : null,
  };
}

/**
 * Whether the wallet carries Bluff's signer under exactly Bluff's one policy. Any entry for our key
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
