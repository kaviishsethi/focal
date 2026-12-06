// /pay/:id read-only receipt & status view against a fetch stub and a stand-in session.
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PaymentView, VerifiedPayment } from "../src/public-api.ts";
import { Pay } from "../src/screens/Pay.tsx";
import { SessionContext, type Session } from "../src/session.ts";

const PAYER = "PayerWa11et1111111111111111111111111111111";

const payment = (patch: Partial<PaymentView> = {}): PaymentView => ({
  id: "set_1",
  role: "payer",
  from: "maya",
  to: "sam",
  amountCents: "2100",
  amountDecimal: "21.00",
  amountLabel: "$21",
  rail: "usdc",
  purpose: "tab",
  status: "requested",
  note: null,
  livePaymentsEnabled: true,
  expiresAt: Date.now() + 3_600_000,
  settledAt: null,
  signature: null,
  explorerUrl: null,
  ...patch,
});

type Reply = { status: number; body: unknown };

function setup(opts: { signedIn?: boolean; view?: Reply; verify?: Reply }) {
  const calls: { method: string; path: string; auth: string | null }[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ method: init.method ?? "GET", path, auth: headers.authorization ?? null });
    const defaultVerify: VerifiedPayment = {
      settlementId: "set_1",
      status: "settled",
      chainProof: "verified",
      provenance: "solana_usdc",
      signature: "sig1234567890abcdef",
      explorerUrl: "https://solscan.io/tx/sig1234567890abcdef",
    };
    const reply: Reply = path.endsWith("/verify")
      ? opts.verify ?? { status: 200, body: defaultVerify }
      : opts.view ?? { status: 200, body: payment() };
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  });
  const address = opts.signedIn === false ? null : PAYER;
  const signIn = vi.fn(async () => PAYER);
  const session: Session = {
    ready: true,
    address,
    signIn,
    accessToken: async () => (address ? "token-1" : null),
    addSigners: async () => undefined,
    removeSigners: async () => undefined,
    applePay: async () => undefined,
  };
  render(
    <SessionContext.Provider value={session}>
      <Pay id="set_1" />
    </SessionContext.Provider>,
  );
  return { calls, signIn, user: userEvent.setup() };
}

describe("/pay/:id read-only receipt", () => {
  it("asks a signed-out visitor to sign in before fetching anything", async () => {
    const { user, signIn, calls } = setup({ signedIn: false });
    await user.click(screen.getByRole("button", { name: "sign in to view receipt" }));
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
  });

  it("renders a read-only tab settlement waiting for 👍 in chat with zero browser-signing controls", async () => {
    const { calls } = setup({});
    expect(await screen.findByRole("heading", { name: "pay sam" })).toBeTruthy();
    expect(screen.getByText("tab settlement")).toBeTruthy();
    expect(screen.getByText("waiting for 👍 in chat")).toBeTruthy();
    expect(screen.getByText("confirm with 👍 in chat to send from your bluff wallet.")).toBeTruthy();
    expect(calls).toEqual([{ method: "GET", path: "/api/payments/set_1", auth: "Bearer token-1" }]);
    expect(screen.queryByRole("button", { name: /review transaction|sign and pay/i })).toBeNull();
  });

  it("renders a settled direct send receipt with Solscan link and refresh status button", async () => {
    const { user, calls } = setup({
      view: {
        status: 200,
        body: payment({
          purpose: "send",
          note: "coffee",
          to: "jo",
          amountCents: "1500",
          amountDecimal: "15.00",
          amountLabel: "$15",
          status: "submitted",
          signature: "sig1234567890abcdef",
          explorerUrl: "https://solscan.io/tx/sig1234567890abcdef",
        }),
      },
    });
    expect(await screen.findByRole("heading", { name: "send to jo" })).toBeTruthy();
    expect(screen.getByText("direct send")).toBeTruthy();
    expect(screen.getByText("coffee")).toBeTruthy();
    expect(screen.getByText("submitted")).toBeTruthy();
    expect(screen.getByText("sent from maya's bluff wallet — waiting on solana to finalize.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "view on solscan ↗" }).getAttribute("href")).toBe("https://solscan.io/tx/sig1234567890abcdef");

    await user.click(screen.getByRole("button", { name: "refresh status" }));
    expect(await screen.findByText("paid on chain")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "sent to jo" })).toBeTruthy();
    expect(screen.getByText("paid from maya's bluff wallet — confirmed in chat.")).toBeTruthy();
    expect(calls).toEqual([
      { method: "GET", path: "/api/payments/set_1", auth: "Bearer token-1" },
      { method: "GET", path: "/api/payments/set_1/verify", auth: "Bearer token-1" },
    ]);
  });

  it("shows the payee where a pending payment stands", async () => {
    setup({ view: { status: 200, body: payment({ role: "payee" }) } });
    expect(await screen.findByRole("heading", { name: "maya pays you" })).toBeTruthy();
    expect(screen.getByText("waiting on maya to confirm in chat.")).toBeTruthy();
  });

  it("turns away a forwarded link (403) and shows expired / failed states cleanly", async () => {
    const { unmount } = render(<></>);
    unmount();

    setup({ view: { status: 403, body: { error: "forbidden" } } });
    expect(await screen.findByRole("heading", { name: "this payment isn't yours" })).toBeTruthy();
  });

  it("shows expired and failed states", async () => {
    const r1 = setup({ view: { status: 200, body: payment({ expiresAt: Date.now() - 1 }) } });
    expect(await screen.findByText("expired")).toBeTruthy();
    expect(screen.getByText("no money moved.")).toBeTruthy();
    expect(screen.getByText("this payment expired. ask bluff for a new one in the chat.")).toBeTruthy();
    expect(r1.calls).toHaveLength(1);
  });

  it("shows a failed payment cleanly", async () => {
    setup({ view: { status: 200, body: payment({ status: "failed" }) } });
    expect(await screen.findByText("failed")).toBeTruthy();
    expect(screen.getByText("no money moved.")).toBeTruthy();
    expect(screen.getByText("that payment didn't go through. ask bluff for a new one in the chat.")).toBeTruthy();
  });
});
