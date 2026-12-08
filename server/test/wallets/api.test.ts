import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatMembers } from "../../src/bot/members.ts";
import { createHttpServer } from "../../src/http/server.ts";
import { IMessageStorage } from "../../src/imessage/storage.ts";
import { createSetupApi, displayName, microsToUsd, type SetupContact } from "../../src/wallets/api.ts";
import { ChatIdentities } from "../../src/wallets/identities.ts";
import { e164, loadAuthorizationKey, loadSignerIds, privyOptions, verifiedMemberWallet, type SignerIds } from "../../src/wallets/privy.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import { fakePrivy, IDS, MEMBER, PAYEE, STRANGER, WALLET_ID } from "./helpers.ts";

const users = {
  "token-maya": { userId: "did:privy:maya", phone: "+1 4155552671", wallet: { id: WALLET_ID, address: MEMBER } },
  "token-new": { userId: "did:privy:new", phone: "+44 7700 900123", wallet: null },
  "token-email": { userId: "did:privy:email", wallet: { id: "wallet_email", address: MEMBER } },
};
const HANDLE = "+14155552671";

let db: DatabaseSync;
let storage: WalletStorage;
let identities: ChatIdentities;
let privy: ReturnType<typeof fakePrivy>;
let stop: (() => Promise<void>) | undefined;
let webRoot: string;

async function serve(
  ids: SignerIds | null = IDS,
  withPrivy = true,
  contact?: () => SetupContact,
  suggestedName?: (memberHandle: string) => string | null,
) {
  const service = createHttpServer({
    storage: new IMessageStorage(db),
    setupApi: createSetupApi({ storage, identities, privy: withPrivy ? privy.sdk : null, ids, contact, suggestedName, logger: { warn: () => {} } }),
    webRoot,
  });
  await new Promise<void>((resolve) => service.server.listen(0, "127.0.0.1", resolve));
  stop = () => service.close();
  const { port } = service.server.address() as AddressInfo;
  return async (method: string, path: string, token?: string, body?: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body,
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, body: text.startsWith("{") ? JSON.parse(text) : null };
  };
}

beforeEach(() => {
  vi.stubEnv("MESSAGES_DEV_WEBHOOK_SECRET", "whsec_test_not_a_real_secret");
  db = new DatabaseSync(":memory:");
  storage = new WalletStorage(db);
  identities = new ChatIdentities(db);
  privy = fakePrivy(users);
  webRoot = mkdtempSync(join(tmpdir(), "focal-web-"));
  mkdirSync(join(webRoot, "assets"));
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><div id=root></div>");
  writeFileSync(join(webRoot, "assets", "app-1a2b.js"), "console.log(1)");
});
afterEach(async () => {
  await stop?.();
  stop = undefined;
  db.close();
  rmSync(webRoot, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const ready = (overrides: object = {}) => ({
  status: "ready",
  walletAddress: MEMBER,
  wallets: [{ address: MEMBER, imported: false }],
  displayName: null,
  signer: "none",
  paused: false,
  balanceUsd: "0.00",
  signers: [{ signerId: IDS.keyQuorumId, policyIds: [IDS.policyId] }],
  ...overrides,
});

describe("setup API auth", () => {
  it("needs a valid access token on every route", async () => {
    const call = await serve();
    for (const [method, route] of [["GET", "state"], ["POST", "name"], ["POST", "signer"], ["POST", "pause"], ["POST", "resume"], ["POST", "revoked"], ["POST", "link"]]) {
      expect((await call(method!, `/api/setup/${route}`)).status).toBe(401);
      expect((await call(method!, `/api/setup/${route}`, "forged")).status).toBe(401);
    }
    expect(privy.getUser).not.toHaveBeenCalled();
  });

  it("refuses a Privy user without a phone number", async () => {
    const call = await serve();
    expect(await call("GET", "/api/setup/state", "token-email")).toMatchObject({ status: 403, body: { error: "no_phone" } });
  });

  it("keys the member by their verified phone number in E.164", async () => {
    const call = await serve();
    await call("GET", "/api/setup/state", "token-maya");
    expect(storage.member(HANDLE)).toMatchObject({ privyUserId: "did:privy:maya", walletId: WALLET_ID, address: MEMBER });
    expect(e164("+1 (415) 555-2671")).toBe("+14155552671");
    expect(e164("+44 7700 900123")).toBe("+447700900123");
    expect(e164("4155552671")).toBeNull();
  });

  it("only answers known routes", async () => {
    const call = await serve();
    expect((await call("GET", "/api/setup/signer", "token-maya")).status).toBe(404);
    expect((await call("POST", "/api/setup/everything", "token-maya")).status).toBe(404);
  });
});

describe("setup state", () => {
  it("says not_ready without focal's signer IDs or Privy credentials", async () => {
    let call = await serve(null);
    expect(await call("GET", "/api/setup/state")).toMatchObject({ status: 200, body: { status: "not_ready" } });
    expect((await call("POST", "/api/setup/signer", "token-maya")).status).toBe(503);
    await stop!();
    call = await serve(IDS, false);
    expect((await call("GET", "/api/setup/state", "token-maya")).body).toEqual({ status: "not_ready" });
  });

  it("returns the wallet, the signer state, the balance and the exact signers to add", async () => {
    privy.balances.set(WALLET_ID, "20123456");
    const call = await serve();
    const { status, body, headers } = await call("GET", "/api/setup/state", "token-maya");
    expect(status).toBe(200);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual(ready({ balanceUsd: "20.12" }));
  });

  it("has no wallet or balance before Privy has made the wallet", async () => {
    const call = await serve();
    const expected = ready({ walletAddress: null, balanceUsd: null });
    delete (expected as { wallets?: unknown }).wallets;
    expect((await call("GET", "/api/setup/state", "token-new")).body).toEqual(expected);
    expect((await call("POST", "/api/setup/signer", "token-new")).status).toBe(409);
  });

  it("has a null balance when Privy can't say", async () => {
    vi.mocked(privy.sdk.wallets().balance.get).mockRejectedValueOnce(new Error("down"));
    const call = await serve();
    expect((await call("GET", "/api/setup/state", "token-maya")).body.balanceUsd).toBeNull();
  });

  it("formats micro-USD as cents, rounded down", () => {
    expect(microsToUsd(0n)).toBe("0.00");
    expect(microsToUsd(46_000_000n)).toBe("46.00");
    expect(microsToUsd(19_339_999n)).toBe("19.33");
  });
});

describe("signer", () => {
  it.each([
    ["active", [{ signer_id: IDS.keyQuorumId, override_policy_ids: [IDS.policyId] }]],
    ["active", [{ signer_id: "someone-else" }, { signer_id: IDS.keyQuorumId, override_policy_ids: [IDS.policyId] }]],
    ["mismatch", [{ signer_id: IDS.keyQuorumId, override_policy_ids: ["pol_other"] }]],
    ["mismatch", [{ signer_id: IDS.keyQuorumId, override_policy_ids: [] }]],
    ["mismatch", [{ signer_id: IDS.keyQuorumId }]],
    ["mismatch", [{ signer_id: IDS.keyQuorumId, override_policy_ids: [IDS.policyId, "pol_other"] }]],
    ["mismatch", [{ signer_id: IDS.keyQuorumId, override_policy_ids: [IDS.policyId] }, { signer_id: IDS.keyQuorumId }]],
    ["none", []],
    ["none", [{ signer_id: "someone-else", override_policy_ids: [IDS.policyId] }]],
  ] as const)("records %s for %j", async (expected, signers) => {
    privy.signers.set(WALLET_ID, signers.map((s) => ({ ...s, override_policy_ids: "override_policy_ids" in s ? [...s.override_policy_ids] : undefined })));
    const call = await serve();
    const { status, body } = await call("POST", "/api/setup/signer", "token-maya");
    expect(status).toBe(200);
    expect(body.signer).toBe(expected);
    expect(storage.member(HANDLE)?.signer).toBe(expected);
    expect(privy.getWallet).toHaveBeenCalledWith(WALLET_ID);
  });

  it("reports Privy being down without changing anything", async () => {
    const call = await serve();
    await call("GET", "/api/setup/state", "token-maya");
    storage.setSigner(HANDLE, "active", Date.now());
    privy.getWallet.mockRejectedValueOnce(new Error("down"));
    expect((await call("POST", "/api/setup/signer", "token-maya")).status).toBe(502);
    expect(storage.member(HANDLE)?.signer).toBe("active");
  });
});

describe("name", () => {
  const name = (value: unknown) => JSON.stringify({ name: value });

  it.each([
    ["sam", "sam"],
    ["  Mary-Jo ", "mary-jo"],
    ["Ana Lucía", "ana lucía"],
    ["abcdefghijklmnopqrst", "abcdefghijklmnopqrst"],
  ])("accepts %j as %j", (input, stored) => {
    expect(displayName(input)).toBe(stored);
  });

  it.each(["", "   ", "-", "- -", "sam2", "sam!", "abcdefghijklmnopqrstu", "sa\tm", 7, null, undefined, ["sam"]])("refuses %j", (input) => {
    expect(displayName(input)).toBeNull();
  });

  it("stores the name lowercase and returns it in the state", async () => {
    const call = await serve();
    expect((await call("GET", "/api/setup/state", "token-maya")).body.displayName).toBeNull();
    const saved = await call("POST", "/api/setup/name", "token-maya", name("  Sam "));
    expect(saved).toMatchObject({ status: 200, body: ready({ displayName: "sam" }) });
    expect(storage.member(HANDLE)?.displayName).toBe("sam");
    expect((await call("GET", "/api/setup/state", "token-maya")).body.displayName).toBe("sam");
    expect((await call("POST", "/api/setup/name", "token-maya", name("maya"))).body.displayName).toBe("maya");
  });

  it("refuses a bad name or body without changing the stored one", async () => {
    const call = await serve();
    await call("POST", "/api/setup/name", "token-maya", name("sam"));
    for (const body of [name("sam2"), name(""), "not json", "null", JSON.stringify({ name: "x".repeat(2000) }), undefined]) {
      expect(await call("POST", "/api/setup/name", "token-maya", body)).toMatchObject({ status: 400, body: { error: "invalid_name" } });
    }
    expect(storage.member(HANDLE)?.displayName).toBe("sam");
  });

  it("needs the member's wallet first", async () => {
    const call = await serve();
    expect((await call("POST", "/api/setup/name", "token-new", name("sam"))).status).toBe(409);
  });
});

describe("chat identity links", () => {
  const telegramId = "5550001234";
  const link = (call: Awaited<ReturnType<typeof serve>>, user: string, token: string) =>
    call("POST", "/api/setup/link", user, JSON.stringify({ token }));

  it("binds the Telegram ID a token was made for to the signed-in member's phone handle, once", async () => {
    const call = await serve();
    const token = identities.issue("telegram", telegramId, Date.now(), "web");
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(identities.member("telegram", telegramId)).toBeUndefined();
    expect(await link(call, "token-maya", token)).toMatchObject({ status: 200, body: ready() });
    expect(identities.member("telegram", telegramId)).toBe(HANDLE);
    // Reuse, even by the same member.
    expect(await link(call, "token-maya", token)).toMatchObject({ status: 410, body: { error: "link_expired" } });
    // Only the token's hash is stored.
    expect(JSON.stringify(db.prepare("SELECT * FROM chat_link_tokens").all())).not.toContain(token);
  });

  it("binds an iMessage email handle, while a phone handle is its own member", async () => {
    const call = await serve();
    const email = "sam.lee@example.com";
    expect(identities.member("imessage", "+14155550001")).toBe("+14155550001");
    expect(identities.member("imessage", email)).toBeUndefined();
    expect((await link(call, "token-maya", identities.issue("imessage", email, Date.now(), "web"))).status).toBe(200);
    expect(identities.member("imessage", email)).toBe(HANDLE);
    expect(identities.member("telegram", email)).toBeUndefined();
  });

  it("refuses a token after 15 minutes", async () => {
    let clock = Date.parse("2026-12-02T01:00:00Z");
    const service = createHttpServer({
      storage: new IMessageStorage(db), webRoot,
      setupApi: createSetupApi({ storage, identities, privy: privy.sdk, ids: IDS, now: () => clock, logger: { warn: () => {} } }),
    });
    await new Promise<void>((resolve) => service.server.listen(0, "127.0.0.1", resolve));
    stop = () => service.close();
    const { port } = service.server.address() as AddressInfo;
    const post = (token: string) => fetch(`http://127.0.0.1:${port}/api/setup/link`, {
      method: "POST", headers: { authorization: "Bearer token-maya" }, body: JSON.stringify({ token }),
    }).then((response) => response.status);
    const late = identities.issue("telegram", "5550009999", clock, "web");
    const inTime = identities.issue("telegram", telegramId, clock, "web");
    clock += 15 * 60_000 - 1;
    expect(await post(inTime)).toBe(200);
    clock += 1;
    expect(await post(late)).toBe(410);
  });

  it("lets a newer token rebind the identity to another member, even before their wallet exists", async () => {
    const call = await serve();
    await link(call, "token-maya", identities.issue("telegram", telegramId, Date.now(), "web"));
    expect(await link(call, "token-new", identities.issue("telegram", telegramId, Date.now(), "web")))
      .toMatchObject({ status: 200, body: { walletAddress: null } });
    expect(identities.member("telegram", telegramId)).toBe("+447700900123");
  });

  it("refuses a missing or malformed token without spending anything", async () => {
    const call = await serve();
    const token = identities.issue("telegram", telegramId, Date.now(), "web");
    for (const body of ["", "{}", JSON.stringify({ token: 7 }), JSON.stringify({ token: `${token}x` })]) {
      expect(await call("POST", "/api/setup/link", "token-maya", body)).toMatchObject({ status: 400, body: { error: "invalid_token" } });
    }
    expect((await link(call, "token-maya", token)).status).toBe(200);
  });
});

describe("chat round 3: proof before binding", () => {
  const telegramId = "5550001234";
  const body = (token: string) => JSON.stringify({ token });

  it("says whose chat identity a token is for without spending it, and binds only on the link call", async () => {
    const call = await serve();
    const token = identities.issue("telegram", telegramId, Date.now(), "web");
    for (let look = 0; look < 2; look++) {
      expect(await call("POST", "/api/setup/link/preview", "token-maya", body(token)))
        .toMatchObject({ status: 200, body: { app: "telegram", label: "…1234" } });
    }
    expect(identities.member("telegram", telegramId)).toBeUndefined();
    expect((await call("POST", "/api/setup/link", "token-maya", body(token))).status).toBe(200);
    expect(identities.member("telegram", telegramId)).toBe(HANDLE);
    expect(await call("POST", "/api/setup/link/preview", "token-maya", body(token))).toMatchObject({ status: 410 });
    // A preview still needs the member signed in, and a well-formed token.
    expect((await call("POST", "/api/setup/link/preview", undefined, body(token))).status).toBe(401);
    expect((await call("POST", "/api/setup/link/preview", "token-maya", body("short"))).status).toBe(400);
  });

  it("never takes a Telegram start token on the web: only the bot's private /start redeems it", async () => {
    const call = await serve();
    const start = identities.issue("telegram", telegramId, Date.now(), "start");
    expect((await call("POST", "/api/setup/link/preview", "token-maya", body(start))).status).toBe(410);
    expect((await call("POST", "/api/setup/link", "token-maya", body(start))).status).toBe(410);
    expect(identities.redeemStart("telegram", start, "someone-else", Date.now())).toBeUndefined();
    const web = identities.redeemStart("telegram", start, telegramId, Date.now())!;
    expect(identities.redeemStart("telegram", start, telegramId, Date.now())).toBeUndefined();
    expect((await call("POST", "/api/setup/link", "token-maya", body(web))).status).toBe(200);
  });

  it("kills a superseded token, so an old link can't overwrite a newer binding", async () => {
    const call = await serve();
    const old = identities.issue("telegram", telegramId, Date.now(), "web");
    const newer = identities.issue("telegram", telegramId, Date.now(), "web");
    expect((await call("POST", "/api/setup/link", "token-new", body(newer))).status).toBe(200);
    expect(await call("POST", "/api/setup/link", "token-maya", body(old))).toMatchObject({ status: 410, body: { error: "link_expired" } });
    expect(identities.member("telegram", telegramId)).toBe("+447700900123");
  });

  it("retires an old phone number's spending authority and chat bindings when the member's phone changes", async () => {
    const people = {
      "token-maya": { userId: "did:privy:maya", phone: "+1 4155552671", wallet: { id: WALLET_ID, address: MEMBER } },
      "token-taker": { userId: "did:privy:taker", phone: "+1 4155552671", wallet: { id: "wallet_taker", address: MEMBER } },
    };
    privy = fakePrivy(people);
    privy.signers.set(WALLET_ID, [{ signer_id: IDS.keyQuorumId, override_policy_ids: [IDS.policyId] }]);
    const call = await serve();
    await call("POST", "/api/setup/signer", "token-maya");
    expect(storage.member(HANDLE)?.signer).toBe("active");
    identities.link(identities.issue("telegram", telegramId, Date.now(), "web"), HANDLE, Date.now());
    const confirmed = storage.recordConfirmation({
      handle: HANDLE, kind: "basket", ref: "offer", amountMicros: 5_000_000n, eventId: "telegram:-1:9", at: Date.now(),
    });

    // Privy now has a new verified phone for maya; the old number may go to someone else.
    people["token-maya"].phone = "+1 4155550000";
    expect((await call("GET", "/api/setup/state", "token-maya")).status).toBe(200);
    expect(storage.member(HANDLE)?.signer).toBe("none");
    expect(storage.member("+14155550000")).toMatchObject({ privyUserId: "did:privy:maya", signer: "none" });
    expect(identities.member("telegram", telegramId)).toBeUndefined();
    expect(storage.reserve(confirmed.id, 5_000_000n, Date.now())).toEqual({ ok: false, reason: "signer_inactive" });

    // The number's new owner signs in: the old row stays without a signer, and no binding comes back.
    expect((await call("GET", "/api/setup/state", "token-taker")).status).toBe(200);
    expect(storage.member(HANDLE)).toMatchObject({ privyUserId: "did:privy:taker", signer: "none" });
    expect(identities.member("telegram", telegramId)).toBeUndefined();
    expect(storage.reserve(confirmed.id, 5_000_000n, Date.now())).toEqual({ ok: false, reason: "signer_inactive" });
  });
});

describe("pause, resume and remove", () => {
  it("pauses and resumes focal for the member", async () => {
    privy.signers.set(WALLET_ID, [{ signer_id: IDS.keyQuorumId, override_policy_ids: [IDS.policyId] }]);
    const call = await serve();
    await call("POST", "/api/setup/signer", "token-maya");
    expect((await call("POST", "/api/setup/pause", "token-maya")).body).toMatchObject({ signer: "active", paused: true });
    expect(storage.member(HANDLE)?.paused).toBe(true);
    expect((await call("GET", "/api/setup/state", "token-maya")).body.paused).toBe(true);
    expect((await call("POST", "/api/setup/resume", "token-maya")).body).toMatchObject({ signer: "active", paused: false });
    expect(storage.member(HANDLE)?.paused).toBe(false);
  });

  it("turns focal back on when a member who removed it while paused approves it again", async () => {
    const grant = [{ signer_id: IDS.keyQuorumId, override_policy_ids: [IDS.policyId] }];
    privy.signers.set(WALLET_ID, grant);
    const call = await serve();
    await call("POST", "/api/setup/signer", "token-maya");
    await call("POST", "/api/setup/pause", "token-maya");
    privy.signers.set(WALLET_ID, []);
    expect((await call("POST", "/api/setup/revoked", "token-maya")).body).toMatchObject({ signer: "none", paused: true });
    privy.signers.set(WALLET_ID, grant);
    expect((await call("POST", "/api/setup/signer", "token-maya")).body).toMatchObject({ signer: "active", paused: false });
    expect(storage.member(HANDLE)?.paused).toBe(false);
  });

  it("keeps the pause when the signer check finds no active signer", async () => {
    const call = await serve();
    await call("GET", "/api/setup/state", "token-maya");
    storage.setPaused(HANDLE, true, Date.now());
    privy.signers.set(WALLET_ID, [{ signer_id: IDS.keyQuorumId }]);
    expect((await call("POST", "/api/setup/signer", "token-maya")).body).toMatchObject({ signer: "mismatch", paused: true });
  });

  it("records the removal once Privy shows our signer gone", async () => {
    privy.signers.set(WALLET_ID, [{ signer_id: IDS.keyQuorumId, override_policy_ids: [IDS.policyId] }]);
    const call = await serve();
    await call("POST", "/api/setup/signer", "token-maya");

    const still = await call("POST", "/api/setup/revoked", "token-maya");
    expect(still).toMatchObject({ status: 409, body: { error: "still_on" } });
    expect(storage.member(HANDLE)?.signer).toBe("active");

    privy.signers.set(WALLET_ID, []);
    expect(await call("POST", "/api/setup/revoked", "token-maya")).toMatchObject({ status: 200, body: { signer: "none" } });
    expect(storage.member(HANDLE)?.signer).toBe("none");
  });
});

describe("web app", () => {
  it("serves the built pages, with /setup and /access falling back to index.html", async () => {
    const call = await serve();
    for (const path of ["/", "/setup", "/access", "/setup/"]) {
      const page = await call("GET", path);
      expect(page.status).toBe(200);
      expect(page.text).toContain("<div id=root>");
      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(page.headers.get("cache-control")).toBe("no-cache");
      expect(page.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    }
    const script = await call("GET", "/assets/app-1a2b.js");
    expect(script).toMatchObject({ status: 200, text: "console.log(1)" });
    expect(script.headers.get("cache-control")).toContain("immutable");
    expect((await call("HEAD", "/setup")).status).toBe(200);
  });

  it("serves nothing outside the build and no other routes", async () => {
    const call = await serve();
    for (const path of ["/o/demo", "/s/thai", "/assets/missing.js", "/../package.json", "/%2e%2e/package.json", "/assets/%00"]) {
      expect((await call("GET", path)).status).toBe(404);
    }
    expect((await call("POST", "/setup")).status).toBe(404);
  });
});

describe("keys and options", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "focal-keys-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("loads the signer IDs, or null until privy:init has finished", () => {
    expect(loadSignerIds(join(dir, "privy.json"))).toBeNull();
    writeFileSync(join(dir, "privy.json"), JSON.stringify(IDS));
    expect(loadSignerIds(join(dir, "privy.json"))).toEqual(IDS);
    writeFileSync(join(dir, "privy.json"), JSON.stringify({ keyQuorumId: "kq" }));
    expect(loadSignerIds(join(dir, "privy.json"))).toBeNull();
    writeFileSync(join(dir, "privy.json"), JSON.stringify({ policyId: "pol" }));
    expect(() => loadSignerIds(join(dir, "privy.json"))).toThrow();
  });

  it("loads the authorization key body without its PEM lines", () => {
    expect(loadAuthorizationKey(join(dir, "missing.pem"))).toBeNull();
    writeFileSync(join(dir, "key.pem"), "-----BEGIN PRIVATE KEY-----\nMIGHAgEA\nMBMGByqG\n-----END PRIVATE KEY-----\n");
    expect(loadAuthorizationKey(join(dir, "key.pem"))).toBe("MIGHAgEAMBMGByqG");
    expect(loadAuthorizationKey(undefined, { PRIVY_AUTHORIZATION_PRIVATE_KEY: "MIGHAgEAMBMGByqG" })).toBe("MIGHAgEAMBMGByqG");
    expect(loadAuthorizationKey(undefined, {
      PRIVY_AUTHORIZATION_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nMIGHAgEA\nMBMGByqG\n-----END PRIVATE KEY-----\n",
    })).toBe("MIGHAgEAMBMGByqG");
    expect(() => loadAuthorizationKey(undefined, { PRIVY_AUTHORIZATION_PRIVATE_KEY: "not valid!" })).toThrow();
  });

  it("loads signer IDs from env when no path is given", () => {
    expect(loadSignerIds(undefined, { PRIVY_KEY_QUORUM_ID: IDS.keyQuorumId, PRIVY_POLICY_ID: IDS.policyId })).toEqual(IDS);
  });

  it("configures Privy from env with automatic retries off", () => {
    expect(privyOptions({})).toBeNull();
    expect(privyOptions({ PRIVY_APP_ID: "app" })).toBeNull();
    expect(privyOptions({ PRIVY_APP_ID: "app", PRIVY_APP_SECRET: "secret" })).toEqual({ appId: "app", appSecret: "secret", maxRetries: 0 });
  });
});

describe("setup contact and imported wallets", () => {
  it("exposes public iMessage and Telegram contact info without auth", async () => {
    const call = await serve(IDS, true, () => ({
      imessage: { enabled: true, handle: "+14155550199" },
      telegram: { enabled: true, username: "focal_bot" },
    }));
    const res = await call("GET", "/api/setup/contact");
    expect(res).toMatchObject({
      status: 200,
      body: {
        imessage: { enabled: true, handle: "+14155550199" },
        telegram: { enabled: true, username: "focal_bot" },
      },
    });
  });

  it("lets a member switch to an imported Privy wallet, resets signer, and verifies ownership", async () => {
    const importedId = "wallet_imported";
    privy = fakePrivy({
      "token-maya": {
        userId: "did:privy:maya",
        phone: "+1 4155552671",
        wallets: [
          { id: WALLET_ID, address: MEMBER, imported: false },
          { id: importedId, address: PAYEE, imported: true },
        ],
      },
    });
    privy.signers.set(WALLET_ID, [{ signer_id: IDS.keyQuorumId, override_policy_ids: [IDS.policyId] }]);
    privy.balances.set(importedId, "42000000");

    const call = await serve();
    await call("POST", "/api/setup/signer", "token-maya");
    expect(storage.member(HANDLE)?.signer).toBe("active");

    // Refuses wallets not owned by the signed-in Privy user.
    expect(await call("POST", "/api/setup/wallet", "token-maya", JSON.stringify({ address: STRANGER }))).toMatchObject({
      status: 404,
      body: { error: "unknown_wallet" },
    });

    // Switches to the imported wallet; signer resets to none until approved on the imported wallet.
    const switched = await call("POST", "/api/setup/wallet", "token-maya", JSON.stringify({ address: PAYEE }));
    expect(switched).toMatchObject({
      status: 200,
      body: {
        walletAddress: PAYEE,
        signer: "none",
        balanceUsd: "42.00",
        wallets: [
          { address: MEMBER, imported: false },
          { address: PAYEE, imported: true },
        ],
      },
    });
    expect(storage.member(HANDLE)).toMatchObject({ walletId: importedId, address: PAYEE, signer: "none" });

    // Subsequent GET /api/setup/state preserves the chosen imported wallet.
    expect((await call("GET", "/api/setup/state", "token-maya")).body).toMatchObject({ walletAddress: PAYEE, signer: "none" });

    // Approving focal's signer on the imported wallet activates it and passes verifiedMemberWallet.
    privy.signers.set(importedId, [{ signer_id: IDS.keyQuorumId, override_policy_ids: [IDS.policyId] }]);
    expect((await call("POST", "/api/setup/signer", "token-maya")).body).toMatchObject({ walletAddress: PAYEE, signer: "active" });
    expect(await verifiedMemberWallet(privy.sdk, storage, HANDLE)).toMatchObject({ walletId: importedId, address: PAYEE, signer: "active" });
  });

  it("auto-fills displayName from Telegram first name once linked, skipping the name step", async () => {
    const members = new ChatMembers(db, storage, identities);
    members.see("tg_group", "9991234", "Sam", Date.now());
    members.see("imsg_group", "+14155550000", "…0000", Date.now());
    const token = identities.issue("telegram", "9991234", Date.now(), "web");
    const call = await serve(IDS, true, undefined, (h) => members.knownName(h));

    // Before linking Telegram, iMessage phone has no known name.
    expect((await call("GET", "/api/setup/state", "token-maya")).body.displayName).toBeNull();
    // Linking Telegram pulls the chat-learned first name ("sam") automatically.
    const linked = await call("POST", "/api/setup/link", "token-maya", JSON.stringify({ token }));
    expect(linked).toMatchObject({ status: 200, body: { displayName: "sam" } });
    expect(storage.member(HANDLE)?.displayName).toBe("sam");
    // Digit fallbacks ("…0000") are never promoted to a display name.
    expect(members.knownName("+14155550000")).toBeNull();
  });
});
