// Typed client for the focal server's setup API. Same origin; every call carries the member's
// Privy access token when they're signed in.
import type { LinkPreview, SetupState } from "./contract.ts";

export class ApiError extends Error {
  constructor(readonly status: number) {
    super(`focal api ${status}`);
  }
}

export interface Api {
  state(): Promise<SetupState>;
  /** Saves what focal calls the member. */
  name(name: string): Promise<SetupState>;
  /** Asks the server to check focal's signer on the wallet and record it. */
  signer(): Promise<SetupState>;
  pause(): Promise<SetupState>;
  resume(): Promise<SetupState>;
  /** Tells the server the signers were removed; it checks with Privy before recording it. */
  revoked(): Promise<SetupState>;
  /** Whose chat identity a setup link's token is for, without spending it. 410 once spent, superseded or expired. */
  linkPreview(token: string): Promise<LinkPreview>;
  /**
   * Binds the chat identity a setup link's token was made for (Telegram, or an iMessage email) to this
   * member. Only on the member's explicit confirm. 410 once spent, superseded or expired.
   */
  link(token: string): Promise<SetupState>;
}

export function createApi(accessToken: () => Promise<string | null>): Api {
  async function request<T = SetupState>(method: "GET" | "POST", route: string, body?: unknown): Promise<T> {
    const token = await accessToken();
    const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`/api/setup/${route}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new ApiError(res.status);
    return (await res.json()) as T;
  }
  return {
    state: () => request("GET", "state"),
    name: (name) => request("POST", "name", { name }),
    signer: () => request("POST", "signer"),
    pause: () => request("POST", "pause"),
    resume: () => request("POST", "resume"),
    revoked: () => request("POST", "revoked"),
    linkPreview: (token) => request<LinkPreview>("POST", "link/preview", { token }),
    link: (token) => request("POST", "link", { token }),
  };
}
