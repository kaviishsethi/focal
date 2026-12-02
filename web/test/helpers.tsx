// Renders the app against the mock API (through a fetch stub) and the mock wallet. Nothing here
// reaches Privy, a Solana RPC or a venue.
import type { ComponentProps } from "react";
import { vi } from "vitest";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import { createMockApi } from "../mock/api.ts";
import { MockWalletProvider } from "../mock/wallet.tsx";

export interface Request {
  method: string;
  path: string;
  authorization: string | null;
}

/** Stubs fetch with the mock API. `fail` returns a status to answer a request with instead. */
export function serveMock(fail?: (req: Request) => number | undefined) {
  const api = createMockApi();
  const requests: Request[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const req: Request = {
      method: init?.method ?? "GET",
      path: new URL(url, "http://bluff.test").pathname,
      authorization: new Headers(init?.headers).get("authorization"),
    };
    requests.push(req);
    const failed = fail?.(req);
    const { status, body } = failed ? { status: failed, body: { error: "test" } } : api(req.method, req.path, req.authorization);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  });
  return requests;
}

type WalletProps = Omit<ComponentProps<typeof MockWalletProvider>, "children">;

export function renderApp(path: string, wallet: WalletProps = {}, fail?: (req: Request) => number | undefined) {
  const requests = serveMock(fail);
  const user = userEvent.setup();
  const view = render(
    <MockWalletProvider {...wallet}>
      <App path={path} />
    </MockWalletProvider>,
  );
  return { ...view, user, requests };
}
