// main.ts runs paper mode unless BLUFF_LIVE=1 and every live piece is there (execution/live.ts).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { chooseExecutor, splitShares } from "../../src/execution/live.ts";
import type { SplitStorage, StoredRequest } from "../../src/split/index.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { signerIdsAtStartup } from "../../src/wallets/privy.ts";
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

describe("signerIdsAtStartup", () => {
  it.each([
    ["isn't JSON", "{ keyQuorumId: kq_secret-ish"],
    ["has the wrong shape", JSON.stringify({ keyQuorumId: 7, policyId: "pol_secret-ish" })],
  ])("falls back to paper, and says why, when the file %s", (_name, contents) => {
    const dir = mkdtempSync(join(tmpdir(), "bluff-ids-"));
    try {
      const path = join(dir, "privy.json");
      writeFileSync(path, contents);
      const warn = vi.fn();
      const ids = signerIdsAtStartup(path, warn);
      expect(ids).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/malformed/));
      expect(JSON.stringify(warn.mock.calls)).not.toContain("secret-ish");
      expect(chooseExecutor({ ...all, ids })).toEqual({ live: false, missing: "Bluff's signer (npm run privy:init)" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a good file and says nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "bluff-ids-"));
    try {
      const path = join(dir, "privy.json");
      writeFileSync(path, JSON.stringify(IDS));
      const warn = vi.fn();
      expect(signerIdsAtStartup(path, warn)).toEqual(IDS);
      expect(signerIdsAtStartup(join(dir, "missing.json"), warn)).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("splitShares", () => {
  const phone = "+14155550102";
  const share = (memberId: string, app: string) => ({
    request: () => ({ memberId, recipient: "payer", amount: 30_000_000n, revision: 1, inChat: true, ambiguousAt: null }) as unknown as StoredRequest,
    scopeOf: () => ({ app, groupId: "g" }),
  }) as unknown as SplitStorage;

  it("gives a share's member as the phone its chat identity is bound to on the split's app, or nobody", () => {
    const identities = new ChatIdentities(new DatabaseSync(":memory:"));
    expect(splitShares(share(phone, "imessage"), identities).request("r")?.member).toBe(phone);
    // A Telegram user is nobody's until bound, and then that member's.
    expect(splitShares(share("7001", "telegram"), identities).request("r")?.member).toBeUndefined();
    identities.link(identities.issue("telegram", "7001", Date.now(), "web"), phone, Date.now());
    expect(splitShares(share("7001", "telegram"), identities).request("r")).toEqual({
      member: phone, recipient: "payer", amount: 30_000_000n, revision: 1, inChat: true, ambiguous: false,
    });
    // The same ID on another app is a different identity.
    expect(splitShares(share("7001", "imessage"), identities).request("r")?.member).toBeUndefined();
  });
});
