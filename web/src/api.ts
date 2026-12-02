// Typed client for the Bluff server's setup API. Same origin; every call carries the member's
// Privy access token when they're signed in.
import type { SetupState } from "./contract.ts";

export class ApiError extends Error {
  constructor(readonly status: number) {
    super(`bluff api ${status}`);
  }
}

export interface Api {
  state(): Promise<SetupState>;
  /** Asks the server to check Bluff's signer on the wallet and record it. */
  signer(): Promise<SetupState>;
  pause(): Promise<SetupState>;
  resume(): Promise<SetupState>;
  /** Tells the server the signers were removed; it checks with Privy before recording it. */
  revoked(): Promise<SetupState>;
}

export function createApi(accessToken: () => Promise<string | null>): Api {
  async function request(method: "GET" | "POST", route: string): Promise<SetupState> {
    const token = await accessToken();
    const res = await fetch(`/api/setup/${route}`, {
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new ApiError(res.status);
    return (await res.json()) as SetupState;
  }
  return {
    state: () => request("GET", "state"),
    signer: () => request("POST", "signer"),
    pause: () => request("POST", "pause"),
    resume: () => request("POST", "resume"),
    revoked: () => request("POST", "revoked"),
  };
}
