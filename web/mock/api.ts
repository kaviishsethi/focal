// The mock Bluff server: the five endpoints of the view-model contract, over in-memory fixtures.
// Vite serves it in dev (mock/vite.ts) and the tests call it through a fetch stub.
import type { CallResult, OfferView, SplitView } from "../src/contract.ts";
import { offers, splits, viewers } from "./fixtures.ts";

export interface MockResponse {
  status: number;
  body: unknown;
}

export type MockApi = (method: string, path: string, authorization: string | null) => MockResponse;

const ok = (body: unknown): MockResponse => ({ status: 200, body });
const fail = (status: number, error: string): MockResponse => ({ status, body: { error } });

const cents = (usd: string): number => Math.round(Number(usd) * 100);
const usd = (c: number): string => (c / 100).toFixed(2);

export function createMockApi(): MockApi {
  const offerState = new Map<string, OfferView>(offers.map((o) => [o.offerId, structuredClone(o)]));
  const splitState = new Map<string, SplitView>(splits.map((s) => [s.splitId, structuredClone(s)]));

  function offerRoute(method: string, offer: OfferView, rest: string[], signedIn: boolean): MockResponse {
    const route = `${method} ${rest[0] ?? ""}/${rest[2] ?? ""}`;
    if (route === "GET /") return ok(offer);
    if (route === "POST legs/drop" && rest[1]) {
      if (offer.status !== "open") return fail(409, offer.status);
      if (offer.legs.length < 2) return fail(409, "last_leg");
      const legs = offer.legs.filter((l) => l.id !== rest[1]);
      if (legs.length === offer.legs.length) return fail(404, "no_leg");
      const total = usd(legs.reduce((sum, l) => sum + cents(l.amountUsd), 0));
      const next = { ...offer, legs, totalUsd: total, maxLossUsd: total };
      offerState.set(offer.offerId, next);
      return ok(next);
    }
    if (route === "POST call/") {
      if (!signedIn) return fail(401, "sign_in");
      if (offer.status !== "open") return fail(409, offer.status);
      // Live calls will return transactions for the member to sign; not built yet.
      if (offer.mode === "live") return fail(501, "live_calls_later");
      offerState.set(offer.offerId, { ...offer, status: "called" });
      const result: CallResult = { mode: "paper", ok: true };
      return ok(result);
    }
    return fail(404, "not_found");
  }

  function splitRoute(method: string, split: SplitView, rest: string[], signedIn: boolean): MockResponse {
    const route = `${method} ${rest.join("/")}`;
    if (route === "GET ") return ok(signedIn ? split : { ...split, you: null, pay: null });
    if (route === "POST paid-elsewhere") {
      if (!signedIn) return fail(401, "sign_in");
      if (split.you?.status !== "owes") return fail(409, "nothing_owed");
      const viewer = viewers[split.splitId];
      const next: SplitView = {
        ...split,
        you: { ...split.you, status: "paid" },
        people: split.people.map((p) => (p.name === viewer ? { ...p, status: "paid" } : p)),
        pay: null,
      };
      splitState.set(split.splitId, next);
      return ok(next);
    }
    return fail(404, "not_found");
  }

  return (method, path, authorization) => {
    const signedIn = /^Bearer \S+$/.test(authorization ?? "");
    const [kind, id = "", ...rest] = path.replace(/^\/api\//, "").split("/").map(decodeURIComponent);
    if (kind === "offers") {
      const offer = offerState.get(id);
      return offer ? offerRoute(method, offer, rest, signedIn) : fail(404, "not_found");
    }
    if (kind === "splits") {
      const split = splitState.get(id);
      return split ? splitRoute(method, split, rest, signedIn) : fail(404, "not_found");
    }
    return fail(404, "not_found");
  };
}
