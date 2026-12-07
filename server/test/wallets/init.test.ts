import { createPublicKey } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initSigner, type PrivyAdmin } from "../../src/wallets/init.ts";
import { buildPolicy } from "../../src/wallets/policy.ts";
import { loadSignerIds } from "../../src/wallets/privy.ts";

let dir: string;
let paths: { keysDir: string; authorizationKeyPath: string; signerIdsPath: string };
let log: ReturnType<typeof vi.fn<(line: string) => void>>;

/** Stands in for Privy's key quorum and policy endpoints. */
function fakeAdmin() {
  const createQuorum = vi.fn(async (_input: { public_keys: string[] }) => ({ id: "kq_new" }));
  const createPolicy = vi.fn(async (_input: unknown) => ({ id: "pol_new" }));
  const admin: PrivyAdmin = { keyQuorums: () => ({ create: createQuorum }), policies: () => ({ create: createPolicy }) };
  return { admin, createQuorum, createPolicy };
}

const ids = () => JSON.parse(readFileSync(paths.signerIdsPath, "utf8"));
const keyPem = () => readFileSync(paths.authorizationKeyPath, "utf8");
const publicKeyOf = (pem: string) => createPublicKey(pem).export({ type: "spki", format: "der" }).toString("base64");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "focal-init-"));
  const keysDir = join(dir, "keys");
  paths = { keysDir: `${keysDir}/`, authorizationKeyPath: join(keysDir, "privy-authorization.pem"), signerIdsPath: join(keysDir, "privy.json") };
  log = vi.fn<(line: string) => void>();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("privy:init", () => {
  it("writes the key, registers it as the quorum, then creates the policy that quorum owns", async () => {
    const { admin, createQuorum, createPolicy } = fakeAdmin();
    expect(await initSigner(admin, paths, log)).toEqual({ keyQuorumId: "kq_new", policyId: "pol_new" });
    expect(statSync(paths.authorizationKeyPath).mode & 0o777).toBe(0o600);
    expect(statSync(paths.keysDir).mode & 0o777).toBe(0o700);
    expect(createQuorum.mock.calls[0]![0]).toMatchObject({ public_keys: [publicKeyOf(keyPem())], authorization_threshold: 1 });
    expect(createPolicy).toHaveBeenCalledWith({ ...buildPolicy(), owner_id: "kq_new" });
    expect(ids()).toEqual({ keyQuorumId: "kq_new", policyId: "pol_new" });
    expect(existsSync(`${paths.signerIdsPath}.tmp`)).toBe(false);
  });

  it("records the quorum before the policy, and a re-run after a failed policy creates only the policy", async () => {
    const first = fakeAdmin();
    first.createPolicy.mockRejectedValueOnce(new Error("privy down"));
    await expect(initSigner(first.admin, paths, log)).rejects.toThrow("privy down");
    expect(ids()).toEqual({ keyQuorumId: "kq_new" });
    expect(loadSignerIds(paths.signerIdsPath)).toBeNull();
    const key = keyPem();

    const again = fakeAdmin();
    expect(await initSigner(again.admin, paths, log)).toEqual({ keyQuorumId: "kq_new", policyId: "pol_new" });
    expect(again.createQuorum).not.toHaveBeenCalled();
    expect(again.createPolicy).toHaveBeenCalledWith({ ...buildPolicy(), owner_id: "kq_new" });
    expect(keyPem()).toBe(key);
    expect(loadSignerIds(paths.signerIdsPath)).toEqual({ keyQuorumId: "kq_new", policyId: "pol_new" });
  });

  it("registers the key already on disk when the quorum call failed last time", async () => {
    const first = fakeAdmin();
    first.createQuorum.mockRejectedValueOnce(new Error("privy down"));
    await expect(initSigner(first.admin, paths, log)).rejects.toThrow("privy down");
    expect(existsSync(paths.signerIdsPath)).toBe(false);
    const key = keyPem();

    const again = fakeAdmin();
    await initSigner(again.admin, paths, log);
    expect(again.createQuorum.mock.calls[0]![0].public_keys).toEqual([publicKeyOf(key)]);
    expect(keyPem()).toBe(key);
  });

  it("refuses once everything is there, without calling Privy", async () => {
    await initSigner(fakeAdmin().admin, paths, log);
    const again = fakeAdmin();
    await expect(initSigner(again.admin, paths, log)).rejects.toThrow(/already set up/);
    expect(again.createQuorum).not.toHaveBeenCalled();
    expect(again.createPolicy).not.toHaveBeenCalled();
  });

  it("refuses a recorded quorum whose key file is gone", async () => {
    const first = fakeAdmin();
    first.createPolicy.mockRejectedValueOnce(new Error("privy down"));
    await expect(initSigner(first.admin, paths, log)).rejects.toThrow();
    rmSync(paths.authorizationKeyPath);
    const again = fakeAdmin();
    await expect(initSigner(again.admin, paths, log)).rejects.toThrow(/key file is missing/);
    expect(again.createPolicy).not.toHaveBeenCalled();
    expect(existsSync(paths.authorizationKeyPath)).toBe(false);
  });

  it("never prints the key", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      await initSigner(fakeAdmin().admin, paths);
      const printed = JSON.stringify([...spies.flatMap((s) => s.mock.calls)]);
      expect(printed).toContain("kq_new");
      const body = keyPem().replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, "");
      for (const line of [body, ...body.match(/.{16}/g)!]) expect(printed).not.toContain(line);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});
