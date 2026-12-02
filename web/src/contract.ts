// What the Bluff server's setup API sends the web app (server/src/wallets/api.ts). Money is a
// decimal string.

export type Signer = "none" | "active" | "mismatch";

/** Exactly what the page passes to Privy's addSigners: Bluff's key quorum under its one policy. */
export interface SignerGrant {
  signerId: string;
  policyIds: string[];
}

export type SetupState =
  | { status: "not_ready" }
  | {
      status: "ready";
      walletAddress: string | null;
      signer: Signer;
      paused: boolean;
      balanceUsd: string | null;
      signers: SignerGrant[];
    };

export type ReadyState = Extract<SetupState, { status: "ready" }>;

/**
 * Privy treats a signer with no policy as unlimited. The page never adds one: every grant must
 * name at least one policy.
 */
export function bounded(signers: readonly SignerGrant[]): boolean {
  return signers.length > 0 && signers.every((s) => s.signerId !== "" && s.policyIds.length > 0 && s.policyIds.every((p) => p !== ""));
}
