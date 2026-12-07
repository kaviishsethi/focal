// The setup API behind /setup and /access. Every call carries the member's Privy access token; the
// member is their Privy user's verified phone number, which is also their iMessage handle.
//
//   GET  /api/setup/state     what the page needs to pick its step
//   POST /api/setup/name      {"name": "sam"}: what Bluff calls the member in the chat
//   POST /api/setup/signer    checks Bluff's signer on the wallet through Privy and records it;
//                             approving Bluff again also turns it back on if it was paused
//   POST /api/setup/pause     Bluff stops reserving money for this member
//   POST /api/setup/resume
//   POST /api/setup/revoked   after the page's removeSigners, checks the signer is gone
//   POST /api/setup/link/preview  {"token": "…"} from the setup link's ?t=: whose chat identity it
//                             is for ({"app": "telegram", "label": "…1234"}), without spending it;
//                             410 when the token is spent, superseded or expired
//   POST /api/setup/link      {"token": "…"}: binds that chat identity (a Telegram ID or an iMessage
//                             email) to this member. The page sends it only on the member's explicit
//                             confirm, after showing the preview. 410 as above
// Every signed-in call first retires the member's old phone numbers: a Privy user whose verified
// phone changed leaves the old row with no signer, and its chat bindings dropped.
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleFallback } from "../bot/transport.ts";
import type { ChatIdentities } from "./identities.ts";
import { identify, usdcBalance, verifySigner, type Identity, type PrivySdk, type PrivyWallet, type SignerIds } from "./privy.ts";
import type { MemberWallet, SignerState, WalletStorage } from "./storage.ts";

export interface SetupContact {
  imessage: { enabled: boolean; handle: string | null };
  telegram: { enabled: boolean; username: string | null };
}

export interface WalletOption {
  address: string;
  imported: boolean;
}

export type SetupState =
  | { status: "not_ready" }
  | {
    status: "ready";
    walletAddress: string | null;
    wallets?: WalletOption[];
    displayName: string | null;
    signer: SignerState;
    paused: boolean;
    balanceUsd: string | null;
    /** Exactly what the page passes to Privy's addSigners. */
    signers: [{ signerId: string; policyIds: [string] }];
  };

/** Whose chat identity a setup link's token is for: the app, and the handle's last four ("…1234"). */
export interface LinkPreview {
  app: "telegram" | "imessage";
  label: string;
}

/**
 * A name as the member typed it, or null if it isn't one: 1-20 letters, spaces or hyphens with at
 * least one letter, trimmed and lowercased ("  Mary-Jo " → "mary-jo").
 */
export function displayName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.trim().toLowerCase();
  return /^[\p{L} -]{1,20}$/u.test(name) && /\p{L}/u.test(name) ? name : null;
}

const MAX_BODY_BYTES = 1024;
/** 128 bits, base64url, as ChatIdentities.issue makes them. */
const linkToken = /^[A-Za-z0-9_-]{22}$/;

/** One field of a small JSON body ({"name": …}, {"token": …} or {"address": …}), or undefined if it's too big or not JSON. */
async function bodyField(request: IncomingMessage, field: "name" | "token" | "address"): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk as Buffer);
  }
  try {
    return (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> | null)?.[field];
  } catch {
    return undefined;
  }
}

/** Micro-USD to whole cents, rounded down: 20_123_456n → "20.12". */
export function microsToUsd(micros: bigint): string {
  const cents = micros / 10_000n;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

export function createSetupApi(options: {
  storage: WalletStorage;
  identities: ChatIdentities;
  privy: PrivySdk | null;
  ids: SignerIds | null;
  contact?: () => SetupContact;
  /** Optional chat-learned display name (e.g. Telegram first name or "call me ...") to skip the name step. */
  suggestedName?: (memberHandle: string) => string | null;
  now?: () => number;
  logger?: Pick<Console, "warn">;
}) {
  const { storage, identities, privy, ids, contact, suggestedName, now = Date.now, logger = console } = options;

  function send(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify(body));
  }

  async function state(
    privy: PrivySdk, ids: SignerIds, member: MemberWallet | undefined, available: readonly PrivyWallet[],
  ): Promise<SetupState> {
    return {
      status: "ready",
      walletAddress: member?.address ?? null,
      ...available.length > 0 && { wallets: available.map((w) => ({ address: w.address, imported: w.imported })) },
      displayName: member?.displayName ?? null,
      signer: member?.signer ?? "none",
      paused: member?.paused ?? false,
      balanceUsd: member ? await usdcBalance(privy, member.walletId).then((m) => (m === null ? null : microsToUsd(m))) : null,
      signers: [{ signerId: ids.keyQuorumId, policyIds: [ids.policyId] }],
    };
  }

  async function handle(request: IncomingMessage, response: ServerResponse, route: string): Promise<void> {
    if (route === "GET contact") {
      request.resume();
      const info: SetupContact = contact?.() ?? {
        imessage: { enabled: false, handle: null },
        telegram: { enabled: false, username: null },
      };
      return send(response, 200, info);
    }
    // Only the name, link and wallet routes have a body; read it before anything else so the request is drained.
    let body: unknown;
    if (route === "POST name") body = await bodyField(request, "name");
    else if (route === "POST link" || route === "POST link/preview") body = await bodyField(request, "token");
    else if (route === "POST wallet") body = await bodyField(request, "address");
    else request.resume();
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
    storage.retireOtherHandles(identity.privyUserId, handle, now(), (old) => identities.retire(old));

    const available: readonly PrivyWallet[] = identity.wallets ?? (identity.wallet ? [{ ...identity.wallet, imported: false }] : []);
    if (route === "POST wallet") {
      if (typeof body !== "string" || !body.trim()) return send(response, 400, { error: "invalid_wallet" });
      const chosen = available.find((w) => w.address === body.trim());
      if (!chosen) return send(response, 404, { error: "unknown_wallet" });
      let selected = storage.saveMember({ handle, privyUserId: identity.privyUserId, walletId: chosen.id, address: chosen.address }, now());
      const signer = await verifySigner(privy, ids, selected.walletId);
      storage.setSigner(handle, signer, now());
      selected = storage.member(handle)!;
      return send(response, 200, await state(privy, ids, selected, available));
    }

    const stored = storage.member(handle);
    const active = (stored && available.find((w) => w.id === stored.walletId && w.address === stored.address))
      ?? available[0];
    let member = active
      ? storage.saveMember({ handle, privyUserId: identity.privyUserId, walletId: active.id, address: active.address }, now())
      : undefined;
    const fillKnownName = () => {
      if (!member || member.displayName || !suggestedName) return;
      const known = displayName(suggestedName(handle));
      if (!known) return;
      storage.setDisplayName(handle, known, now());
      member = storage.member(handle)!;
    };
    fillKnownName();
    if (route === "GET state") return send(response, 200, await state(privy, ids, member, available));
    // A binding is to the phone handle, so it doesn't wait for the wallet.
    if (route === "POST link/preview") {
      if (typeof body !== "string" || !linkToken.test(body)) return send(response, 400, { error: "invalid_token" });
      const linked = identities.describe(body, now());
      if (!linked) return send(response, 410, { error: "link_expired" });
      return send(response, 200, { app: linked.app, label: handleFallback(linked.handle) } satisfies LinkPreview);
    }
    if (route === "POST link") {
      if (typeof body !== "string" || !linkToken.test(body)) return send(response, 400, { error: "invalid_token" });
      if (!identities.link(body, handle, now())) return send(response, 410, { error: "link_expired" });
      // Linking Telegram can unlock a first name already seen in chat, letting the member skip the name screen.
      fillKnownName();
      return send(response, 200, await state(privy, ids, member, available));
    }
    if (!member) return send(response, 409, { error: "no_wallet" });

    if (route === "POST signer" || route === "POST revoked") {
      const signer = await verifySigner(privy, ids, member.walletId);
      storage.setSigner(handle, signer, now());
      if (route === "POST signer" && signer === "active") storage.setPaused(handle, false, now());
      member = storage.member(handle)!;
      if (route === "POST revoked" && signer !== "none") {
        logger.warn("focal signer still on a wallet after removal");
        return send(response, 409, { error: "still_on" });
      }
    } else if (route === "POST name") {
      const name = displayName(body);
      if (!name) return send(response, 400, { error: "invalid_name" });
      storage.setDisplayName(handle, name, now());
      member = storage.member(handle)!;
    } else if (route === "POST pause" || route === "POST resume") {
      storage.setPaused(handle, route === "POST pause", now());
      member = storage.member(handle)!;
    }
    send(response, 200, await state(privy, ids, member, available));
  }

  const routes = new Set([
    "GET contact", "GET state", "POST name", "POST signer", "POST wallet", "POST pause", "POST resume", "POST revoked", "POST link", "POST link/preview",
  ]);

  /** Answers a request under /api/setup/. */
  return async function setupApi(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    const route = `${request.method} ${path.slice("/api/setup/".length)}`;
    if (!routes.has(route)) {
      request.resume();
      return send(response, 404, { error: "not_found" });
    }
    try {
      await handle(request, response, route);
    } catch {
      logger.warn("Setup API request failed", { route });
      if (!response.headersSent) send(response, 502, { error: "privy_unavailable" });
    }
  };
}

export type SetupApi = ReturnType<typeof createSetupApi>;
