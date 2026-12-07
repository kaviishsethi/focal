// What the focal server's setup API sends the web app (server/src/wallets/api.ts). Money is a
// decimal string.

export type Signer = "none" | "active" | "mismatch";

/** Exactly what the page passes to Privy's addSigners: focal's key quorum under its one policy. */
export interface SignerGrant {
  signerId: string;
  policyIds: string[];
}

export interface SetupContact {
  imessage: { enabled: boolean; handle: string | null };
  telegram: { enabled: boolean; username: string | null };
}

export interface WalletOption {
  address: string;
  imported: boolean;
}

export type SetupState =
  | { status: "not_ready" }
  | {
      status: "ready";
      walletAddress: string | null;
      wallets?: WalletOption[];
      /** What focal calls the member in the chat; null until they've said. */
      displayName: string | null;
      signer: Signer;
      paused: boolean;
      balanceUsd: string | null;
      signers: SignerGrant[];
    };

export type ReadyState = Extract<SetupState, { status: "ready" }>;

/** Whose chat identity a setup link's token is for, before anything is linked: "…1234" on telegram. */
export interface LinkPreview {
  app: "telegram" | "imessage";
  label: string;
}

/**
 * The server's name rule (server/src/wallets/api.ts displayName), so the page can enable continue:
 * 1-20 letters, spaces or hyphens with at least one letter, trimmed and lowercased.
 */
export function displayName(input: string): string | null {
  const name = input.trim().toLowerCase();
  return /^[\p{L} -]{1,20}$/u.test(name) && /\p{L}/u.test(name) ? name : null;
}

/**
 * Privy treats a signer with no policy as unlimited. The page never adds one: every grant must
 * name at least one policy.
 */
export function bounded(signers: readonly SignerGrant[]): boolean {
  return signers.length > 0 && signers.every((s) => s.signerId !== "" && s.policyIds.length > 0 && s.policyIds.every((p) => p !== ""));
}
