import { fileURLToPath } from "node:url";

const keysDir = fileURLToPath(new URL("../../../data/keys/", import.meta.url));

export const walletConfig = {
  keysDir,
  /** The P-256 private key that authorises Bluff's signer. Written once by `npm run privy:init`. */
  authorizationKeyPath: `${keysDir}privy-authorization.pem`,
  /** The non-secret IDs of Bluff's key quorum and its one policy. */
  signerIdsPath: `${keysDir}privy.json`,
  /** How long a "call", "pay" or 👍 can be spent against after it arrives. */
  confirmationWindowMs: 10 * 60_000,
  caip2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
} as const;
