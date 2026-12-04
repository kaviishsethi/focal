// A browser Solana wallet, read-only: find the extensions the visitor has (Solflare, Phantom, Backpack, or any
// wallet that injects `window.solana`), connect one to learn its public key, and let it go. Nothing here signs: the
// address only feeds read-only calls (GET /api/wallet/balance, the guard preview's usdc check). No npm wallet
// adapter: each of these extensions injects the same small connect/disconnect surface.
import { useCallback, useEffect, useState } from "react";

interface PublicKeyLike {
  toString(): string;
}

/** The part of an injected provider this module uses. */
export interface InjectedSolana {
  publicKey?: PublicKeyLike | null;
  isPhantom?: boolean;
  isSolflare?: boolean;
  isBackpack?: boolean;
  connect(options?: { onlyIfTrusted?: boolean }): Promise<{ publicKey?: PublicKeyLike } | boolean | void>;
  disconnect?(): Promise<void> | void;
  on?(event: "disconnect" | "accountChanged", handler: (key?: PublicKeyLike | null) => void): void;
  off?(event: "disconnect" | "accountChanged", handler: (key?: PublicKeyLike | null) => void): void;
  removeListener?(event: "disconnect" | "accountChanged", handler: (key?: PublicKeyLike | null) => void): void;
}

export type WalletId = "solflare" | "phantom" | "backpack" | "injected";

export interface DetectedWallet {
  id: WalletId;
  /** "solflare", "phantom", "backpack", or "solana wallet" for an unnamed injected one. */
  name: string;
  provider: InjectedSolana;
}

/** Install links for when nothing is there. */
export const WALLET_INSTALL = [
  { name: "solflare", href: "https://solflare.com" },
  { name: "phantom", href: "https://phantom.com" },
] as const;

type WalletWindow = Window & {
  solflare?: InjectedSolana;
  phantom?: { solana?: InjectedSolana };
  backpack?: InjectedSolana;
  solana?: InjectedSolana;
};

const usable = (p: unknown): p is InjectedSolana => typeof p === "object" && p !== null && typeof (p as InjectedSolana).connect === "function";

/** The wallets this browser has, named ones first. One provider injected under two names is listed once. */
export function detectWallets(win: Window | undefined = typeof window === "undefined" ? undefined : window): DetectedWallet[] {
  if (!win) return [];
  const w = win as WalletWindow;
  const found: DetectedWallet[] = [];
  const add = (id: WalletId, name: string, provider: unknown) => {
    if (usable(provider) && !found.some((f) => f.provider === provider)) found.push({ id, name, provider });
  };
  add("solflare", "solflare", w.solflare);
  add("phantom", "phantom", w.phantom?.solana);
  add("backpack", "backpack", w.backpack);
  const injected = w.solana;
  if (usable(injected)) {
    const id: WalletId = injected.isSolflare ? "solflare" : injected.isPhantom ? "phantom" : injected.isBackpack ? "backpack" : "injected";
    // A named wallet that also took window.solana is already listed under its own name.
    if (!found.some((f) => f.id === id && id !== "injected")) add(id, id === "injected" ? "solana wallet" : id, injected);
  }
  return found;
}

/** No extension in this browser, or the visitor said no in the wallet's own prompt. */
export class WalletError extends Error {
  readonly reason: "none" | "rejected";

  constructor(reason: "none" | "rejected") {
    super(reason === "none" ? "no solana wallet in this browser." : "the wallet didn't connect.");
    this.reason = reason;
  }
}

/** Connects `wallet` (the first detected without one) and returns its base58 public key. */
export async function connectWallet(wallet: DetectedWallet | undefined = detectWallets()[0]): Promise<{ address: string; wallet: DetectedWallet }> {
  if (!wallet) throw new WalletError("none");
  let result: Awaited<ReturnType<InjectedSolana["connect"]>>;
  try {
    result = await wallet.provider.connect();
  } catch {
    throw new WalletError("rejected");
  }
  // Phantom and Backpack answer with the key; Solflare answers `true` and sets provider.publicKey.
  const key = (typeof result === "object" && result?.publicKey) || wallet.provider.publicKey;
  const address = key ? key.toString() : "";
  if (!address) throw new WalletError("rejected");
  return { address, wallet };
}

/** Lets the wallet go. A wallet that can't disconnect (or throws doing it) is simply forgotten on this side. */
export async function disconnectWallet(wallet: DetectedWallet | null | undefined): Promise<void> {
  try {
    await wallet?.provider.disconnect?.();
  } catch {
    // forgotten either way
  }
}

/** "7xKq…3fP2" */
export function shortAddress(address: string): string {
  return address.length <= 12 ? address : `${address.slice(0, 4)}…${address.slice(-4)}`;
}

export interface WalletState {
  address: string | null;
  wallet: DetectedWallet | null;
  /** The wallets to choose from, once a connect found more than one. */
  choices: DetectedWallet[] | null;
  busy: boolean;
  /** "none" when there's no extension here, a short line when a connect failed; null otherwise. */
  problem: "none" | string | null;
  connect: (wallet?: DetectedWallet) => Promise<void>;
  disconnect: () => Promise<void>;
}

/**
 * One connected wallet for a page. `connect()` with no argument connects the only wallet there is, or lists the
 * choices when there are several. The address clears when the wallet disconnects itself.
 */
export function useSolanaWallet(): WalletState {
  const [address, setAddress] = useState<string | null>(null);
  const [wallet, setWallet] = useState<DetectedWallet | null>(null);
  const [choices, setChoices] = useState<DetectedWallet[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const provider = wallet?.provider;
    if (!provider?.on) return;
    const gone = () => {
      setAddress(null);
      setWallet(null);
    };
    const switched = (key?: PublicKeyLike | null) => (key ? setAddress(key.toString()) : gone());
    provider.on("disconnect", gone);
    provider.on("accountChanged", switched);
    return () => {
      const off = (provider.off ?? provider.removeListener)?.bind(provider);
      off?.("disconnect", gone);
      off?.("accountChanged", switched);
    };
  }, [wallet]);

  const connect = useCallback(async (pick?: DetectedWallet) => {
    setProblem(null);
    const found = detectWallets();
    if (!pick && found.length === 0) {
      setProblem("none");
      return;
    }
    if (!pick && found.length > 1) {
      setChoices(found);
      return;
    }
    setChoices(null);
    setBusy(true);
    try {
      const connected = await connectWallet(pick ?? found[0]);
      setWallet(connected.wallet);
      setAddress(connected.address);
    } catch (e) {
      setProblem(e instanceof WalletError && e.reason === "none" ? "none" : "the wallet didn't connect. try again.");
    } finally {
      setBusy(false);
    }
  }, []);

  const disconnect = useCallback(async () => {
    const was = wallet;
    setAddress(null);
    setWallet(null);
    setChoices(null);
    setProblem(null);
    await disconnectWallet(was);
  }, [wallet]);

  return { address, wallet, choices, busy, problem, connect, disconnect };
}
