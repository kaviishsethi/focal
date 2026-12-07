// A Solana wallet's SOL and USDC, read from the RPC focal stamps receipts through (SOLANA_RPC_URL), else public
// mainnet. Read-only: two JSON-RPC reads and nothing signed. The RPC's URL may carry an API key, so a reply names only
// its host, never the URL.
import { isAddress } from "@solana/kit";
import { clusterOf } from "../receipts/memo.ts";
import { USDC_MINT } from "../wallets/policy.ts";

// The JSON contract, copied verbatim into web/src/public-api.ts: change both together.
export interface WalletBalanceResponse {
  address: string;
  cluster: "mainnet-beta" | "devnet";
  solBalance: number;
  usdcBalance: number;
  /** The RPC's hostname only ("ny.rpc.orbitflare.com"): never its path or query, where a key would be. */
  rpcHost: string;
}

export const publicRpcUrl = "https://api.mainnet-beta.solana.com";
const timeoutMs = 5_000;
const solDecimals = 9;
const usdcDecimals = 6;

/** A wallet that couldn't be read: the RPC didn't answer, or answered an error. */
export class RpcReadError extends Error {}

export const isSolanaAddress = (text: string) => isAddress(text);

export const rpcHost = (rpcUrl: string) => new URL(rpcUrl).hostname;

async function rpc<T>(fetchImpl: typeof fetch, rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  let response: Response;
  try {
    response = await fetchImpl(rpcUrl, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new RpcReadError("solana rpc unreachable");
  }
  if (!response.ok) throw new RpcReadError(`solana rpc ${method} answered ${response.status}`);
  const body = await response.json().catch(() => undefined) as { result?: T; error?: unknown } | undefined;
  if (!body || body.error !== undefined || !("result" in body)) throw new RpcReadError(`solana rpc ${method} failed`);
  return body.result as T;
}

/** A whole-unit amount as a number, from base units and decimals (exact until 2^53 base units). */
const units = (base: bigint, decimals: number) => Number(base) / 10 ** decimals;

/** Sums `owner`'s USDC accounts, in base units. */
export async function usdcBaseUnits(fetchImpl: typeof fetch, rpcUrl: string, owner: string): Promise<bigint> {
  const accounts = await rpc<{ value: { account: { data: { parsed?: { info?: { tokenAmount?: { amount?: string } } } } } }[] }>(
    fetchImpl, rpcUrl, "getTokenAccountsByOwner", [owner, { mint: USDC_MINT }, { encoding: "jsonParsed", commitment: "confirmed" }],
  );
  return accounts.value.reduce((sum, { account }) => {
    const amount = account.data.parsed?.info?.tokenAmount?.amount;
    return sum + (amount !== undefined && /^\d+$/.test(amount) ? BigInt(amount) : 0n);
  }, 0n);
}

/** The wallet's SOL and USDC. Throws RpcReadError. `address` must already be a valid Solana address. */
export async function readWalletBalance(address: string, rpcUrl: string, fetchImpl: typeof fetch = fetch): Promise<WalletBalanceResponse> {
  const [lamports, usdc] = await Promise.all([
    rpc<{ value: number }>(fetchImpl, rpcUrl, "getBalance", [address, { commitment: "confirmed" }]),
    usdcBaseUnits(fetchImpl, rpcUrl, address),
  ]);
  return {
    address, cluster: clusterOf(rpcUrl),
    solBalance: units(BigInt(lamports.value), solDecimals), usdcBalance: units(usdc, usdcDecimals),
    rpcHost: rpcHost(rpcUrl),
  };
}
