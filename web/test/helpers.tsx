// Renders the app against the mock backend (through a fetch stub) and the mock wallet. Nothing
// here reaches Privy, a Solana RPC or a venue.
import type { ComponentProps } from "react";
import { vi } from "vitest";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.tsx";
import { createMockBackend, type MockRequest } from "../mock/api.ts";
import type { PresetName } from "../mock/fixtures.ts";
import { MockWalletProvider } from "../mock/wallet.tsx";

type WalletProps = Omit<ComponentProps<typeof MockWalletProvider>, "children" | "backend">;

/** `fail` can answer a request with a status instead of the mock backend. */
export function renderApp(path: string, preset: PresetName = "new", wallet: WalletProps = {}, fail?: (req: MockRequest) => number | undefined) {
  const backend = createMockBackend(preset);
  const requests: MockRequest[] = [];
  vi.stubGlobal("fetch", backend.fetch((req) => {
    requests.push(req);
    return fail?.(req);
  }));
  const user = userEvent.setup();
  const view = render(
    <MockWalletProvider backend={backend} {...wallet}>
      <App path={path} />
    </MockWalletProvider>,
  );
  return { ...view, user, requests, backend };
}
