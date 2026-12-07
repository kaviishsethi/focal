// The mock backend: a stand-in for both focal's setup API and the member's wallet in Privy, kept
// in memory. The mock wallet (mock/wallet.tsx) changes the wallet's signers the way Privy does,
// and the mock API checks them the way the server does. Tests and `npm run dev` without a Privy
// app ID both reach it through a fetch stub, so nothing here talks to Privy or the network.
import { displayName, type SetupContact, type SetupState, type Signer, type SignerGrant } from "../src/contract.ts";
import { mockDashboardRoute } from "./dashboard.ts";
import { GRANTS, MEMBER_ADDRESS, PRESETS, type PresetName } from "./fixtures.ts";

export const IMPORTED_ADDRESS = "9H71btLSR6hAHKCvv9mt7iD1NDbTZHYF6HsWvkSYWtzo";

export interface MockRequest {
  method: string;
  path: string;
  authorization: string | null;
  body: unknown;
}

export type MockBackend = ReturnType<typeof createMockBackend>;

export function createMockBackend(name: PresetName = "new") {
  const preset = structuredClone(PRESETS[name]);
  const wallet = { signers: preset.walletSigners, balanceUsd: preset.balanceUsd };
  const wallets = new Map<string, { address: string; imported: boolean; signers: SignerGrant[]; balanceUsd: string }>([
    [MEMBER_ADDRESS, { address: MEMBER_ADDRESS, imported: false, signers: wallet.signers, balanceUsd: wallet.balanceUsd }],
  ]);
  let activeAddress = MEMBER_ADDRESS;
  const contact: SetupContact = {
    imessage: { enabled: true, handle: "+14155550199" },
    telegram: { enabled: true, username: "focal_bot" },
  };
  const agent = { ready: preset.ready, paused: preset.paused, signer: "none" as Signer, signers: preset.signers, name: preset.displayName };
  /** Setup-link tokens already spent. "expired-…" tokens never work. */
  const spent = new Set<string>();

  const active = () => wallets.get(activeAddress)!;

  // Same rule as the server's verifySigner: focal's key quorum, under exactly its one policy.
  const check = (addr = activeAddress): Signer => {
    const target = wallets.get(addr)!;
    const ours = target.signers.filter((s) => s.signerId === GRANTS[0]!.signerId);
    if (ours.length === 0) return "none";
    return ours.every((s) => s.policyIds.length === 1 && s.policyIds[0] === GRANTS[0]!.policyIds[0]) ? "active" : "mismatch";
  };
  agent.signer = check();

  const state = (): SetupState => ({
    status: "ready",
    walletAddress: activeAddress,
    wallets: [...wallets.values()].map((w) => ({ address: w.address, imported: w.imported })),
    displayName: agent.name,
    signer: agent.signer,
    paused: agent.paused,
    balanceUsd: active().balanceUsd,
    signers: agent.signers,
  });

  function api({ method, path, authorization, body }: MockRequest): { status: number; body: unknown } {
    const route = `${method} ${path.replace(/^\/api\/setup\//, "")}`;
    if (route === "GET contact") return { status: 200, body: contact };
    if (!agent.ready) return route === "GET state" ? { status: 200, body: { status: "not_ready" } } : { status: 503, body: { error: "not_ready" } };
    if (!/^Bearer \S+$/.test(authorization ?? "")) return { status: 401, body: { error: "sign_in" } };
    switch (route) {
      case "GET state":
        return { status: 200, body: state() };
      case "POST name": {
        const name = displayName(String((body as { name?: unknown } | null)?.name ?? ""));
        if (!name) return { status: 400, body: { error: "invalid_name" } };
        agent.name = name;
        return { status: 200, body: state() };
      }
      case "POST wallet": {
        const address = String((body as { address?: unknown } | null)?.address ?? "").trim();
        if (!address) return { status: 400, body: { error: "invalid_wallet" } };
        if (!wallets.has(address)) return { status: 404, body: { error: "unknown_wallet" } };
        activeAddress = address;
        agent.signer = check(address);
        return { status: 200, body: state() };
      }
      case "POST signer":
        agent.signer = check();
        // Approving focal again turns it back on, as on the server.
        if (agent.signer === "active") agent.paused = false;
        return { status: 200, body: state() };
      case "POST pause":
      case "POST resume":
        agent.paused = route === "POST pause";
        return { status: 200, body: state() };
      case "POST link/preview": {
        const token = String((body as { token?: unknown } | null)?.token ?? "");
        if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return { status: 400, body: { error: "invalid_token" } };
        if (spent.has(token) || token.startsWith("expired")) return { status: 410, body: { error: "link_expired" } };
        return { status: 200, body: { app: "telegram", label: "…1234" } };
      }
      case "POST link": {
        const token = String((body as { token?: unknown } | null)?.token ?? "");
        if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return { status: 400, body: { error: "invalid_token" } };
        if (spent.has(token) || token.startsWith("expired")) return { status: 410, body: { error: "link_expired" } };
        spent.add(token);
        return { status: 200, body: state() };
      }
      case "POST revoked":
        agent.signer = check();
        return agent.signer === "none" ? { status: 200, body: state() } : { status: 409, body: { error: "still_on" } };
      default:
        return { status: 404, body: { error: "not_found" } };
    }
  }

  /** A fetch that answers /api/setup/ (and dev dashboard routes) from this backend. */
  function fetch(onRequest?: (req: MockRequest) => number | undefined): typeof globalThis.fetch {
    return async (input, init) => {
      const parsed = new URL(String(input), "http://focal.test");
      const req: MockRequest = {
        method: init?.method ?? "GET",
        path: parsed.pathname,
        authorization: new Headers(init?.headers).get("authorization"),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      const failed = onRequest?.(req);
      const dash = failed ? null : mockDashboardRoute(req.method, req.path, parsed.search);
      const { status, body } = failed ? { status: failed, body: { error: "test" } } : dash ?? api(req);
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    };
  }

  return {
    preset,
    wallet,
    contact,
    fetch,
    /** Privy's addSigners appends to the wallet's signers; removeSigners clears them all. */
    addSigners(signers: SignerGrant[], address = activeAddress) {
      const target = wallets.get(address) ?? active();
      target.signers = [...target.signers, ...structuredClone(signers)];
      if (target.address === MEMBER_ADDRESS) wallet.signers = target.signers;
    },
    removeSigners(address = activeAddress) {
      const target = wallets.get(address) ?? active();
      target.signers = [];
      if (target.address === MEMBER_ADDRESS) wallet.signers = target.signers;
    },
    importWallet(address = IMPORTED_ADDRESS) {
      if (!wallets.has(address)) {
        wallets.set(address, { address, imported: true, signers: [], balanceUsd: "0.00" });
      }
      return address;
    },
    deposit(amountUsd: string, address = activeAddress) {
      const target = wallets.get(address) ?? active();
      target.balanceUsd = (Number(target.balanceUsd) + Number(amountUsd)).toFixed(2);
      if (target.address === MEMBER_ADDRESS) wallet.balanceUsd = target.balanceUsd;
    },
  };
}
