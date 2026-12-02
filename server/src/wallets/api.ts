// The setup API behind /setup and /access. Every call carries the member's Privy access token; the
// member is their Privy user's verified phone number, which is also their iMessage handle.
//
//   GET  /api/setup/state     what the page needs to pick its step
//   POST /api/setup/signer    checks Bluff's signer on the wallet through Privy and records it
//   POST /api/setup/pause     Bluff stops reserving money for this member
//   POST /api/setup/resume
//   POST /api/setup/revoked   after the page's removeSigners, checks the signer is gone
import type { IncomingMessage, ServerResponse } from "node:http";
import { identify, usdcBalance, verifySigner, type Identity, type PrivySdk, type SignerIds } from "./privy.ts";
import type { MemberWallet, SignerState, WalletStorage } from "./storage.ts";

export type SetupState =
  | { status: "not_ready" }
  | {
    status: "ready";
    walletAddress: string | null;
    signer: SignerState;
    paused: boolean;
    balanceUsd: string | null;
    /** Exactly what the page passes to Privy's addSigners. */
    signers: [{ signerId: string; policyIds: [string] }];
  };

/** Micro-USD to whole cents, rounded down: 20_123_456n → "20.12". */
export function microsToUsd(micros: bigint): string {
  const cents = micros / 10_000n;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

export function createSetupApi(options: {
  storage: WalletStorage;
  privy: PrivySdk | null;
  ids: SignerIds | null;
  now?: () => number;
  logger?: Pick<Console, "warn">;
}) {
  const { storage, privy, ids, now = Date.now, logger = console } = options;

  function send(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify(body));
  }

  async function state(privy: PrivySdk, ids: SignerIds, member: MemberWallet | undefined): Promise<SetupState> {
    return {
      status: "ready",
      walletAddress: member?.address ?? null,
      signer: member?.signer ?? "none",
      paused: member?.paused ?? false,
      balanceUsd: member ? await usdcBalance(privy, member.walletId).then((m) => (m === null ? null : microsToUsd(m))) : null,
      signers: [{ signerId: ids.keyQuorumId, policyIds: [ids.policyId] }],
    };
  }

  async function handle(request: IncomingMessage, response: ServerResponse, route: string): Promise<void> {
    if (!privy || !ids) {
      if (route === "GET state") send(response, 200, { status: "not_ready" } satisfies SetupState);
      else send(response, 503, { error: "not_ready" });
      return;
    }
    const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1];
    const identity: Identity | null = token ? await identify(privy, token) : null;
    if (!identity) return send(response, 401, { error: "sign_in" });
    if (!identity.handle) return send(response, 403, { error: "no_phone" });
    const { handle } = identity;

    let member = identity.wallet
      ? storage.saveMember({ handle, privyUserId: identity.privyUserId, walletId: identity.wallet.id, address: identity.wallet.address }, now())
      : undefined;
    if (route === "GET state") return send(response, 200, await state(privy, ids, member));
    if (!member) return send(response, 409, { error: "no_wallet" });

    if (route === "POST signer" || route === "POST revoked") {
      const signer = await verifySigner(privy, ids, member.walletId);
      storage.setSigner(handle, signer, now());
      member = storage.member(handle)!;
      if (route === "POST revoked" && signer !== "none") {
        logger.warn("Bluff signer still on a wallet after removal");
        return send(response, 409, { error: "still_on" });
      }
    } else if (route === "POST pause" || route === "POST resume") {
      storage.setPaused(handle, route === "POST pause", now());
      member = storage.member(handle)!;
    }
    send(response, 200, await state(privy, ids, member));
  }

  const routes = new Set(["GET state", "POST signer", "POST pause", "POST resume", "POST revoked"]);

  /** Answers a request under /api/setup/. */
  return async function setupApi(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    request.resume();
    const route = `${request.method} ${path.slice("/api/setup/".length)}`;
    if (!routes.has(route)) return send(response, 404, { error: "not_found" });
    try {
      await handle(request, response, route);
    } catch {
      logger.warn("Setup API request failed", { route });
      if (!response.headersSent) send(response, 502, { error: "privy_unavailable" });
    }
  };
}

export type SetupApi = ReturnType<typeof createSetupApi>;
