// One-time setup of focal's signer in the Privy app: `npm run privy:init -w server`. Each step is
// written down before the next one starts, so a run that stops part-way picks up where it stopped:
//   1. a P-256 authorization key, saved to data/keys/privy-authorization.pem (600)
//   2. that key registered as a 1-of-1 key quorum; its ID goes into privy.json at once
//   3. the one shared policy from buildPolicy(), owned by that quorum so only focal's key can change
//      it; its ID is added to privy.json
// privy.json is only ever replaced whole (a temp file, then rename). A re-run with the key and the
// quorum but no policy creates only the policy; with all three it refuses. A privy.json whose key
// file is missing also refuses, since that quorum's key is gone. It creates resources in the Privy
// app, so the lead runs it, once. It never prints the key.
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PrivyClient } from "@privy-io/node";
import type { KeyQuorumCreateParams, PolicyCreateParams } from "@privy-io/node/resources";
import { walletConfig } from "./config.ts";
import { buildPolicy } from "./policy.ts";
import { privyOptions, readSignerIdsFile, type SignerIds, type SignerIdsFile } from "./privy.ts";

/** The part of `PrivyClient` privy:init uses, so tests can stand in for it. */
export interface PrivyAdmin {
  keyQuorums(): { create(input: KeyQuorumCreateParams): PromiseLike<{ id: string }> };
  policies(): { create(input: PolicyCreateParams): PromiseLike<{ id: string }> };
}

type Paths = Record<"keysDir" | "authorizationKeyPath" | "signerIdsPath", string>;

function writeIds(path: string, ids: SignerIdsFile): void {
  const temp = `${path}.tmp`;
  writeFileSync(temp, `${JSON.stringify(ids, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

export async function initSigner(privy: PrivyAdmin, paths: Paths = walletConfig, log: (line: string) => void = console.info): Promise<SignerIds> {
  const { keysDir, authorizationKeyPath, signerIdsPath } = paths;
  const recorded = readSignerIdsFile(signerIdsPath);
  const hasKey = existsSync(authorizationKeyPath);
  if (recorded?.policyId) throw new Error("focal's signer is already set up; privy:init never overwrites it");
  if (recorded && !hasKey) throw new Error("privy.json names a key quorum but its authorization key file is missing");

  mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  chmodSync(keysDir, 0o700);
  if (!hasKey) {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    writeFileSync(authorizationKeyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { flag: "wx", mode: 0o600 });
    log("Saved focal's authorization key");
  }

  let keyQuorumId = recorded?.keyQuorumId;
  if (!keyQuorumId) {
    const publicKey = createPublicKey(readFileSync(authorizationKeyPath, "utf8"));
    ({ id: keyQuorumId } = await privy.keyQuorums().create({
      public_keys: [publicKey.export({ type: "spki", format: "der" }).toString("base64")],
      authorization_threshold: 1,
      display_name: "focal server",
    }));
    writeIds(signerIdsPath, { keyQuorumId });
    log(`Registered key quorum ${keyQuorumId}`);
  }

  const { id: policyId } = await privy.policies().create({ ...buildPolicy(), owner_id: keyQuorumId });
  const ids: SignerIds = { keyQuorumId, policyId };
  writeIds(signerIdsPath, ids);
  log(`focal signer ready: key quorum ${keyQuorumId}, policy ${policyId}`);
  return ids;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = privyOptions();
    if (!options) throw new Error("PRIVY_APP_ID and PRIVY_APP_SECRET are required");
    await initSigner(new PrivyClient(options));
  } catch (error) {
    console.error(`privy:init stopped: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exitCode = 1;
  }
}
