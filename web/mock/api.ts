// The mock backend: a stand-in for both focal's setup API and the member's wallet in Privy, kept
// in memory. The mock wallet (mock/wallet.tsx) changes the wallet's signers the way Privy does,
// and the mock API checks them the way the server does. Tests and `npm run dev` without a Privy
// app ID both reach it through a fetch stub, so nothing here talks to Privy or the network.
import { displayName, type SetupState, type Signer, type SignerGrant } from "../src/contract.ts";
import { GRANTS, MEMBER_ADDRESS, PRESETS, type PresetName } from "./fixtures.ts";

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
  const agent = { ready: preset.ready, paused: preset.paused, signer: "none" as Signer, signers: preset.signers, name: preset.displayName };
  /** Setup-link tokens already spent. "expired-…" tokens never work. */
  const spent = new Set<string>();

  // Same rule as the server's verifySigner: focal's key quorum, under exactly its one policy.
  const check = (): Signer => {
    const ours = wallet.signers.filter((s) => s.signerId === GRANTS[0]!.signerId);
    if (ours.length === 0) return "none";
    return ours.every((s) => s.policyIds.length === 1 && s.policyIds[0] === GRANTS[0]!.policyIds[0]) ? "active" : "mismatch";
  };
  agent.signer = check();

  const state = (): SetupState => ({
    status: "ready",
    walletAddress: MEMBER_ADDRESS,
    displayName: agent.name,
    signer: agent.signer,
    paused: agent.paused,
    balanceUsd: wallet.balanceUsd,
    signers: agent.signers,
  });

  function api({ method, path, authorization, body }: MockRequest): { status: number; body: unknown } {
    const route = `${method} ${path.replace(/^\/api\/setup\//, "")}`;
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

  /** A fetch that answers /api/setup/ from this backend. `fail` can answer a request with a status instead. */
  function fetch(onRequest?: (req: MockRequest) => number | undefined): typeof globalThis.fetch {
    return async (input, init) => {
      const req: MockRequest = {
        method: init?.method ?? "GET",
        path: new URL(String(input), "http://bluff.test").pathname,
        authorization: new Headers(init?.headers).get("authorization"),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      const failed = onRequest?.(req);
      const { status, body } = failed ? { status: failed, body: { error: "test" } } : api(req);
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    };
  }

  return {
    preset,
    wallet,
    fetch,
    /** Privy's addSigners appends to the wallet's signers; removeSigners clears them all. */
    addSigners(signers: SignerGrant[]) {
      wallet.signers = [...wallet.signers, ...structuredClone(signers)];
    },
    removeSigners() {
      wallet.signers = [];
    },
    deposit(amountUsd: string) {
      wallet.balanceUsd = (Number(wallet.balanceUsd) + Number(amountUsd)).toFixed(2);
    },
  };
}
