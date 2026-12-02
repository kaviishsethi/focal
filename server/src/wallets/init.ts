// One-time setup of Bluff's signer in the Privy app: `npm run privy:init -w server`.
//   1. generates a P-256 authorization key
//   2. registers it as a 1-of-1 key quorum
//   3. creates the one shared policy from buildPolicy(), owned by that quorum so only Bluff's key
//      can change it
//   4. saves the private key to data/keys/privy-authorization.pem (600) and the IDs to privy.json
// It refuses to run if either file exists. It creates resources in the Privy app, so the lead runs
// it, once.
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { PrivyClient } from "@privy-io/node";
import { walletConfig } from "./config.ts";
import { buildPolicy } from "./policy.ts";
import { privyOptions, type SignerIds } from "./privy.ts";

async function run(): Promise<void> {
  const { keysDir, authorizationKeyPath, signerIdsPath } = walletConfig;
  for (const path of [authorizationKeyPath, signerIdsPath]) {
    if (existsSync(path)) throw new Error(`${path} already exists; privy:init never overwrites it`);
  }
  const options = privyOptions();
  if (!options) throw new Error("PRIVY_APP_ID and PRIVY_APP_SECRET are required");
  const privy = new PrivyClient(options);

  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const quorum = await privy.keyQuorums().create({
    public_keys: [publicKey.export({ type: "spki", format: "der" }).toString("base64")],
    authorization_threshold: 1,
    display_name: "bluff server",
  });
  const policy = await privy.policies().create({ ...buildPolicy(), owner_id: quorum.id });

  mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  chmodSync(keysDir, 0o700);
  writeFileSync(authorizationKeyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { flag: "wx", mode: 0o600 });
  const ids: SignerIds = { keyQuorumId: quorum.id, policyId: policy.id };
  writeFileSync(signerIdsPath, `${JSON.stringify(ids, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  console.info(`Bluff signer ready: key quorum ${ids.keyQuorumId}, policy ${ids.policyId}`);
}

try {
  await run();
} catch (error) {
  console.error(`privy:init stopped: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
}
