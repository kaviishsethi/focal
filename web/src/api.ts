// Typed client for the Bluff server. Same origin; every call carries the Privy access token when
// the member is signed in.
import type { CallResult, OfferView, SplitView } from "./contract.ts";

export class ApiError extends Error {
  constructor(readonly status: number) {
    super(`bluff api ${status}`);
  }
}

export interface Api {
  getOffer(id: string): Promise<OfferView>;
  dropLeg(id: string, legId: string): Promise<OfferView>;
  callOffer(id: string): Promise<CallResult>;
  getSplit(id: string): Promise<SplitView>;
  paidElsewhere(id: string): Promise<SplitView>;
}

export function createApi(accessToken: () => Promise<string | null>): Api {
  async function request<T>(method: "GET" | "POST", path: string): Promise<T> {
    const token = await accessToken();
    const res = await fetch(`/api${path}`, {
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new ApiError(res.status);
    return (await res.json()) as T;
  }
  const seg = encodeURIComponent;
  return {
    getOffer: (id) => request("GET", `/offers/${seg(id)}`),
    dropLeg: (id, legId) => request("POST", `/offers/${seg(id)}/legs/${seg(legId)}/drop`),
    callOffer: (id) => request("POST", `/offers/${seg(id)}/call`),
    getSplit: (id) => request("GET", `/splits/${seg(id)}`),
    paidElsewhere: (id) => request("POST", `/splits/${seg(id)}/paid-elsewhere`),
  };
}
