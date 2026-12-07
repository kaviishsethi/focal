import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMockBackend, IMPORTED_ADDRESS } from "../mock/api.ts";
import { GRANTS, MEMBER_ADDRESS } from "../mock/fixtures.ts";
import { MockWalletProvider } from "../mock/wallet.tsx";
import { bounded, displayName, type ReadyState } from "../src/contract.ts";
import { normalizeSolanaPrivateKey } from "../src/lib/solana-key.ts";
import { Name, parseFundAmount } from "../src/screens/Setup.tsx";
import { renderApp } from "./helpers.tsx";

const heading = (name: string | RegExp) => screen.findByRole("heading", { name });

describe("/setup", () => {
  it("walks a new member through sign in, their name, focal's signer, add money and done", async () => {
    const onAddSigners = vi.fn();
    const onApplePay = vi.fn();
    const { user, backend, requests } = renderApp("/setup", "new", { onAddSigners, onApplePay });

    await heading("Set up focal");
    await user.click(screen.getByRole("button", { name: "Sign in with your number" }));

    await heading("What should focal call you?");
    const field = screen.getByRole("textbox", { name: "What should focal call you?" });
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("placeholder")).toBe("sam");
    expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty("disabled", true);
    await user.type(field, "  Sam ");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(requests.find((r) => r.path === "/api/setup/name")).toMatchObject({ method: "POST", body: { name: "sam" } });

    await heading("focal moves money only when you say so");
    for (const row of ["Only on your “call” or “fade” in the chat", "Never more than the amount you say", "Pause or remove focal anytime"]) {
      expect(screen.getByText(row)).toBeTruthy();
    }
    expect(screen.queryByText(/limit/i)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Let focal act on my calls" }));

    // Verbatim: the server's signers, with its one policy.
    expect(onAddSigners).toHaveBeenCalledTimes(1);
    expect(onAddSigners).toHaveBeenCalledWith(GRANTS);
    expect(requests.some((r) => r.method === "POST" && r.path === "/api/setup/signer" && r.authorization === "Bearer mock-access-token")).toBe(true);

    await screen.findByRole("dialog", { name: "add money" });
    await user.click(screen.getByRole("button", { name: "$50" }));
    await user.click(screen.getByRole("button", { name: "add $50" }));
    expect(onApplePay).toHaveBeenCalledWith("50");
    expect(backend.wallet.balanceUsd).toBe("50.00");

    await heading("You’re set.");
    expect(screen.getByText("Back to the chat.")).toBeTruthy();
    expect(within(document.getElementById("main")!).getByRole("link", { name: "Open dashboard" }).getAttribute("href")).toBe("/dashboard");
    expect(within(document.getElementById("main")!).getByRole("link", { name: "Back to iMessage" }).getAttribute("href")).toBe("sms:%2B14155550199");
  });

  it("opens AddFunds prefilled to ?fund= even for an already-funded member", async () => {
    window.history.replaceState(null, "", "/setup?fund=45");
    const { user } = renderApp("/setup?fund=45", "returning");
    const dialog = await screen.findByRole("dialog", { name: "add money" });
    expect(within(dialog).getByTestId("amount").textContent).toBe("$45");
    await user.click(within(dialog).getByRole("button", { name: "skip for now" }));
    expect(window.location.search).toBe("");
    await heading("You’re set.");
    expect(screen.getByRole("link", { name: "Back to iMessage" }).getAttribute("href")).toBe("sms:%2B14155550199");
  });

  it("links back to Telegram on Done after confirming a Telegram setup link", async () => {
    const token = "CCCCCCCCCCCCCCCCCCCCCC";
    window.history.replaceState(null, "", `/setup?t=${token}`);
    const { user } = renderApp(`/setup?t=${token}`, "returning");
    await user.click(await screen.findByRole("button", { name: "Link Telegram" }));
    await user.click(await screen.findByRole("button", { name: "OK" }));
    await heading("You’re set.");
    expect(screen.getByRole("link", { name: "Back to Telegram" }).getAttribute("href")).toBe("https://t.me/focal_bot");
  });

  it("shows the two-step text-first + Privy flow on bare /setup, and skips straight to Privy with ?t=", async () => {
    renderApp("/setup", "new");
    await heading("Set up focal");
    const imsg = await screen.findByRole("link", { name: /Text focal on iMessage/i });
    expect(imsg.getAttribute("href")).toBe("sms:%2B14155550199?&body=setup");
    const tg = screen.getByRole("link", { name: /Open Telegram/i });
    expect(tg.getAttribute("href")).toBe("https://t.me/focal_bot?start=setup");
  });

  it("lets a member import an existing Solana wallet and approve focal on it", async () => {
    const onImportWallet = vi.fn();
    const { user, requests } = renderApp("/setup", "named", { onImportWallet });
    await heading("focal moves money only when you say so");

    await user.click(screen.getByRole("button", { name: "Import wallet" }));
    const dialog = await screen.findByRole("dialog", { name: "Import Solana wallet" });
    const input = within(dialog).getByLabelText("Solana private key");
    const submit = within(dialog).getByRole("button", { name: "Import and use wallet" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    const fakeBase58Key = "5MaiiCavjCmn9Hs1o3eznqDEhRwxo7pXiAYez7keQUviUkauRiTMD8DrESdrNjN8zd9mTmVhRvBJeg5vhyvgrAhG";
    await user.type(input, fakeBase58Key);
    expect(submit.disabled).toBe(false);
    await user.click(submit);

    expect(onImportWallet).toHaveBeenCalledWith(fakeBase58Key);
    expect(requests.find((r) => r.path === "/api/setup/wallet")).toMatchObject({
      method: "POST",
      body: { address: IMPORTED_ADDRESS },
    });
    expect(screen.queryByRole("dialog", { name: "Import Solana wallet" })).toBeNull();
    // Stays on Approve until the imported wallet grants focal's policy-bounded signer.
    await heading("focal moves money only when you say so");
    await user.click(screen.getByRole("button", { name: "Let focal act on my calls" }));
    await screen.findByRole("dialog", { name: "add money" });
  });

  it("never links a chat silently: it says whose chat it is and links only on the member's tap", async () => {
    const token = "AAAAAAAAAAAAAAAAAAAAAA";
    window.history.replaceState(null, "", `/setup?t=${token}`);
    const { user, requests } = renderApp(`/setup?t=${token}`);
    await user.click(await screen.findByRole("button", { name: "Sign in with your number" }));
    await heading("Link Telegram");
    expect(screen.getByText("Connect …1234 to this wallet. You’ll confirm call and fade amounts in your Telegram group.")).toBeTruthy();
    // Asked, not linked.
    expect(requests.filter((r) => r.path.startsWith("/api/setup/link"))).toEqual([
      { method: "POST", path: "/api/setup/link/preview", authorization: "Bearer mock-access-token", body: { token } },
    ]);

    await user.click(screen.getByRole("button", { name: "Link Telegram" }));
    expect(requests.filter((r) => r.path === "/api/setup/link")).toEqual([
      { method: "POST", path: "/api/setup/link", authorization: "Bearer mock-access-token", body: { token } },
    ]);
    const done = await screen.findByRole("alertdialog", { name: "Telegram linked" });
    expect(done.textContent).toContain("…1234 can call and fade from this wallet now.");
    expect(window.location.search).toBe("");
    await user.click(screen.getByRole("button", { name: "OK" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await heading("What should focal call you?");
  });

  it("lets someone the link wasn't meant for back out without linking anything", async () => {
    const token = "BBBBBBBBBBBBBBBBBBBBBB";
    window.history.replaceState(null, "", `/setup?t=${token}`);
    const { user, requests } = renderApp(`/setup?t=${token}`, "named");
    await heading("Link Telegram");
    await user.click(screen.getByRole("button", { name: "Not me" }));
    await heading("focal moves money only when you say so");
    expect(requests.some((r) => r.path === "/api/setup/link")).toBe(false);
    expect(window.location.search).toBe("");
  });

  it("says a spent or expired setup link has expired", async () => {
    renderApp("/setup?t=expiredAAAAAAAAAAAAAAA", "signed-in");
    await heading("That link’s expired");
    expect(screen.getByText("Say call in the chat for a new one.")).toBeTruthy();
  });

  it("offers a retry when the link can't reach focal", async () => {
    let fail = true;
    const { user } = renderApp("/setup?t=AAAAAAAAAAAAAAAAAAAAAA", "named", {}, (r) => (r.path.startsWith("/api/setup/link") && fail ? 502 : undefined));
    await heading("Couldn’t link your chat");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await user.click(await screen.findByRole("button", { name: "Link Telegram" }));
    await user.click(await screen.findByRole("button", { name: "OK" }));
    await heading("focal moves money only when you say so");
  });

  it("lets a member skip adding money", async () => {
    const { user } = renderApp("/setup", "named");
    await user.click(await screen.findByRole("button", { name: "Let focal act on my calls" }));
    await user.click(await screen.findByRole("button", { name: "skip for now" }));
    await heading("You’re set.");
  });

  it("refuses locally to add a signer with no policy", async () => {
    const onAddSigners = vi.fn();
    const { user, requests } = renderApp("/setup", "no-policy", { onAddSigners });
    await user.click(await screen.findByRole("button", { name: "Let focal act on my calls" }));
    expect((await screen.findByRole("alert")).textContent).toBe("focal’s setup isn’t right yet. Try again later.");
    expect(onAddSigners).not.toHaveBeenCalled();
    expect(requests.some((r) => r.path === "/api/setup/signer")).toBe(false);
  });

  it("replaces a signer under the wrong policy instead of adding a second one", async () => {
    const onRemoveSigners = vi.fn();
    const { user, backend } = renderApp("/setup", "mismatch", { onRemoveSigners });
    await user.click(await screen.findByRole("button", { name: "Let focal act on my calls" }));
    await screen.findByRole("dialog", { name: "add money" });
    expect(onRemoveSigners).toHaveBeenCalledTimes(1);
    expect(backend.wallet.signers).toEqual(GRANTS);
  });

  it("says so when the server can't confirm the signer", async () => {
    const { user } = renderApp("/setup", "named", {}, (r) => (r.path === "/api/setup/signer" ? 502 : undefined));
    await user.click(await screen.findByRole("button", { name: "Let focal act on my calls" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn’t reach focal. Try again.");
    expect(screen.getByRole("heading", { name: "focal moves money only when you say so" })).toBeTruthy();
  });

  it("doesn't add focal's signer again on a retry after the server's answer was lost", async () => {
    const onAddSigners = vi.fn();
    let signerCalls = 0;
    // The first check finds no signer; the one after addSigners never answers the page.
    const { user, backend } = renderApp("/setup", "named", { onAddSigners }, (r) =>
      r.path === "/api/setup/signer" && ++signerCalls === 2 ? 502 : undefined,
    );
    await user.click(await screen.findByRole("button", { name: "Let focal act on my calls" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn’t reach focal. Try again.");
    await user.click(screen.getByRole("button", { name: "Let focal act on my calls" }));
    await screen.findByRole("dialog", { name: "add money" });
    expect(onAddSigners).toHaveBeenCalledTimes(1);
    expect(backend.wallet.signers).toEqual(GRANTS);
  });

  it("skips the name for a member focal already has one for", async () => {
    const { requests } = renderApp("/setup", "named");
    await heading("focal moves money only when you say so");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(requests.some((r) => r.path === "/api/setup/name")).toBe(false);
  });

  it("keeps continue off until the field holds a name", async () => {
    const { user } = renderApp("/setup", "signed-in");
    const field = await screen.findByRole("textbox", { name: "What should focal call you?" });
    const go = () => screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement;
    for (const typed of ["   ", "-", "sam2", "sam!"]) {
      await user.clear(field);
      await user.type(field, typed);
      expect(go().disabled).toBe(true);
    }
    await user.clear(field);
    await user.type(field, "abcdefghijklmnopqrstuvwxyz");
    expect((field as HTMLInputElement).value).toBe("abcdefghijklmnopqrst");
    expect(go().disabled).toBe(false);
    await user.clear(field);
    await user.type(field, "Mary-Jo{Enter}");
    await heading("focal moves money only when you say so");
  });

  it("prefills the name focal already has", async () => {
    const state: ReadyState = { status: "ready", walletAddress: MEMBER_ADDRESS, displayName: "sam", signer: "none", paused: false, balanceUsd: "0.00", signers: GRANTS };
    const onDone = vi.fn();
    const backend = createMockBackend("named");
    vi.stubGlobal("fetch", backend.fetch());
    const user = userEvent.setup();
    render(
      <MockWalletProvider backend={backend}>
        <Name state={state} onDone={onDone} />
      </MockWalletProvider>,
    );
    const field = screen.getByRole("textbox", { name: "What should focal call you?" }) as HTMLInputElement;
    expect(field.value).toBe("sam");
    await user.type(field, "my");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ displayName: "sammy" })));
  });

  it("stays on sign in when the member backs out", async () => {
    const { user } = renderApp("/setup", "new", { onSignIn: () => false });
    await user.click(await screen.findByRole("button", { name: "Sign in with your number" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Sign in didn’t finish. Try again.");
  });

  it("lands a member with focal on but no money on add money", async () => {
    renderApp("/setup", "approved");
    expect(await screen.findByRole("dialog", { name: "add money" })).toBeTruthy();
  });

  it("shows a fully set-up member done, with a link to access", async () => {
    renderApp("/setup", "returning");
    await heading("You’re set.");
    expect(screen.getByRole("link", { name: "Pause or remove focal" }).getAttribute("href")).toBe("/access");
  });

  it("skips add money for a member who already has some", async () => {
    const { user } = renderApp("/setup", "funded");
    await user.click(await screen.findByRole("button", { name: "Let focal act on my calls" }));
    await heading("You’re set.");
  });

  it("says focal isn't set up yet before the server has its signer", async () => {
    renderApp("/setup", "not-ready");
    await heading("focal isn’t set up yet");
    expect(within(screen.getByRole("main")).queryByRole("button")).toBeNull();
  });
});

describe("display names", () => {
  it("follows the server's rule: 1-20 letters, spaces or hyphens, trimmed and lowercase", () => {
    expect(displayName("  Mary-Jo ")).toBe("mary-jo");
    expect(displayName("Ana Lucía")).toBe("ana lucía");
    for (const bad of ["", "  ", "-", "sam2", "sam!", "abcdefghijklmnopqrstu"]) expect(displayName(bad)).toBeNull();
  });
});

describe("fund amount parsing", () => {
  it("normalizes positive dollar strings and rejects invalid ones", () => {
    expect(parseFundAmount("45")).toBe("45");
    expect(parseFundAmount("12.50")).toBe("12.50");
    expect(parseFundAmount("0025")).toBe("25");
    for (const bad of [null, "", "0", "0.00", "-5", "abc", "100000", "12.345"]) {
      expect(parseFundAmount(bad)).toBeNull();
    }
  });
});

describe("solana private key normalization", () => {
  it("accepts base58 private keys and 64-byte JSON arrays, and rejects invalid input", () => {
    const base58 = "5MaiiCavjCmn9Hs1o3eznqDEhRwxo7pXiAYez7keQUviUkauRiTMD8DrESdrNjN8zd9mTmVhRvBJeg5vhyvgrAhG";
    expect(normalizeSolanaPrivateKey(`  ${base58}  `)).toBe(base58);
    const jsonBytes = JSON.stringify(Array.from({ length: 64 }, (_, i) => i + 1));
    const encoded = normalizeSolanaPrivateKey(jsonBytes);
    expect(encoded).toBeTruthy();
    expect(encoded).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
    for (const bad of ["", "short", "0OIl".repeat(16), "[1,2,3]", JSON.stringify(Array(64).fill(300))]) {
      expect(normalizeSolanaPrivateKey(bad)).toBeNull();
    }
  });
});

describe("bounded signers", () => {
  it("needs every signer to name a policy", () => {
    expect(bounded(GRANTS)).toBe(true);
    expect(bounded([])).toBe(false);
    expect(bounded([{ signerId: "kq", policyIds: [] }])).toBe(false);
    expect(bounded([{ signerId: "kq", policyIds: [""] }])).toBe(false);
    expect(bounded([...GRANTS, { signerId: "kq", policyIds: [] }])).toBe(false);
  });
});
