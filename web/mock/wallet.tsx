// A stand-in for Privy: sign-in succeeds at once, and signers and deposits change the mock
// backend's wallet in memory. Used by tests, and by `npm run dev` when no Privy app ID is set.
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { SignerGrant } from "../src/contract.ts";
import { SessionContext, type Session } from "../src/session.ts";
import type { MockBackend } from "./api.ts";
import { MEMBER_ADDRESS } from "./fixtures.ts";

export function MockWalletProvider(props: {
  children: ReactNode;
  backend: MockBackend;
  /** Return false to act as a member backing out of sign-in. */
  onSignIn?: () => boolean;
  onAddSigners?: (signers: SignerGrant[]) => void;
  onRemoveSigners?: () => void;
  onApplePay?: (amountUsd: string) => void;
}) {
  const [address, setAddress] = useState<string | null>(props.backend.preset.signedIn ? MEMBER_ADDRESS : null);
  const signedIn = useRef(address !== null);
  const handlers = useRef(props);
  handlers.current = props;

  const session = useMemo<Session>(
    () => ({
      ready: true,
      address,
      async signIn() {
        if (!signedIn.current && handlers.current.onSignIn?.() === false) return null;
        signedIn.current = true;
        setAddress(MEMBER_ADDRESS);
        return MEMBER_ADDRESS;
      },
      accessToken: async () => (signedIn.current ? "mock-access-token" : null),
      async addSigners(signers) {
        handlers.current.onAddSigners?.(signers);
        handlers.current.backend.addSigners(signers);
      },
      async removeSigners() {
        handlers.current.onRemoveSigners?.();
        handlers.current.backend.removeSigners();
      },
      async applePay(amountUsd) {
        handlers.current.onApplePay?.(amountUsd);
        handlers.current.backend.deposit(amountUsd);
      },
    }),
    [address],
  );
  return <SessionContext.Provider value={session}>{props.children}</SessionContext.Provider>;
}
