// Fixtures for the mock backend: one preset per state the pages have to handle.
import type { SignerGrant } from "../src/contract.ts";

// A random ed25519 public key made for these fixtures. Nobody holds it.
export const MEMBER_ADDRESS = "BG1Ch1rkDv6473VC31HRJFg7zzfAGvsMGvMnHnAXJK1b";

/** focal's signer as the mock server hands it out. */
export const GRANTS: SignerGrant[] = [{ signerId: "kq_bluff_mock", policyIds: ["pol_bluff_mock"] }];

export interface Preset {
  /** Whether the member starts signed in. */
  signedIn: boolean;
  /** What the server already calls the member, if anything. */
  displayName: string | null;
  /** False when the server has no signer IDs yet (before privy:init). */
  ready: boolean;
  /** Signers already on the member's wallet in "Privy". */
  walletSigners: SignerGrant[];
  paused: boolean;
  balanceUsd: string;
  /** What the server hands the page to add; a broken server could send an empty policy list. */
  signers: SignerGrant[];
}

const base: Preset = { signedIn: false, displayName: null, ready: true, walletSigners: [], paused: false, balanceUsd: "0.00", signers: GRANTS };

export const PRESETS = {
  new: base,
  "signed-in": { ...base, signedIn: true },
  named: { ...base, signedIn: true, displayName: "sam" },
  funded: { ...base, signedIn: true, displayName: "sam", balanceUsd: "20.00" },
  "not-ready": { ...base, ready: false },
  approved: { ...base, signedIn: true, displayName: "sam", walletSigners: GRANTS },
  returning: { ...base, signedIn: true, displayName: "sam", walletSigners: GRANTS, balanceUsd: "20.00" },
  paused: { ...base, signedIn: true, displayName: "sam", walletSigners: GRANTS, paused: true, balanceUsd: "20.00" },
  mismatch: { ...base, signedIn: true, displayName: "sam", walletSigners: [{ signerId: "kq_bluff_mock", policyIds: [] }] },
  "no-policy": { ...base, signedIn: true, displayName: "sam", signers: [{ signerId: "kq_bluff_mock", policyIds: [] }] },
} satisfies Record<string, Preset>;

export type PresetName = keyof typeof PRESETS;
