// main.ts runs paper mode unless BLUFF_LIVE=1 and every live piece is there (execution/live.ts).
import { describe, expect, it } from "vitest";
import { chooseExecutor } from "../../src/execution/live.ts";
import { fakePrivy, IDS } from "../wallets/helpers.ts";

const privy = fakePrivy().sdk;
const all = {
  env: { BLUFF_LIVE: "1", SOLANA_RPC_URL: "https://rpc.example/secret-token-123" },
  privy,
  authorizationKey: "MIGHAgEAMBMGByqGSM49-test-only",
  ids: IDS,
};

describe("chooseExecutor", () => {
  it("is live only with BLUFF_LIVE=1 and every piece present", () => {
    expect(chooseExecutor(all)).toEqual({ live: true, privy, authorizationKey: all.authorizationKey, rpcUrl: all.env.SOLANA_RPC_URL });
  });

  it("stays paper, quietly, when live isn't asked for, whatever else is set", () => {
    for (const value of [undefined, "0", "true", "yes", " 1"]) {
      expect(chooseExecutor({ ...all, env: { ...all.env, BLUFF_LIVE: value } })).toEqual({ live: false, missing: null });
    }
  });

  it.each([
    ["Privy's app", { privy: null }, "PRIVY_APP_ID and PRIVY_APP_SECRET"],
    ["the authorization key", { authorizationKey: null }, "Bluff's signer (npm run privy:init)"],
    ["the signer IDs", { ids: null }, "Bluff's signer (npm run privy:init)"],
    ["the RPC", { env: { BLUFF_LIVE: "1", SOLANA_RPC_URL: " " } }, "SOLANA_RPC_URL"],
  ])("stays paper without %s, and names what's missing but never a value", (_name, override, missing) => {
    const choice = chooseExecutor({ ...all, ...override });
    expect(choice).toEqual({ live: false, missing });
    const said = JSON.stringify(choice);
    for (const value of [all.authorizationKey, all.env.SOLANA_RPC_URL, "secret-token"]) expect(said).not.toContain(value);
  });

  it("names every missing piece at once", () => {
    expect(chooseExecutor({ env: { BLUFF_LIVE: "1" }, privy: null, authorizationKey: null, ids: null })).toEqual({
      live: false, missing: "PRIVY_APP_ID and PRIVY_APP_SECRET, Bluff's signer (npm run privy:init), SOLANA_RPC_URL",
    });
  });
});
