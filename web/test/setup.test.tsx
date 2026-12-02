import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { GRANTS } from "../mock/fixtures.ts";
import { bounded } from "../src/contract.ts";
import { renderApp } from "./helpers.tsx";

const heading = (name: string | RegExp) => screen.findByRole("heading", { name });

describe("/setup", () => {
  it("walks a new member through sign in, bluff's signer, add money and done", async () => {
    const onAddSigners = vi.fn();
    const onApplePay = vi.fn();
    const { user, backend, requests } = renderApp("/setup", "new", { onAddSigners, onApplePay });

    await heading("set up bluff");
    await user.click(screen.getByRole("button", { name: "sign in with your number" }));

    await heading("bluff moves money only when you say so");
    for (const row of ["only on your “call” or “pay” in the chat", "never more than the amount you say", "pause or remove bluff anytime"]) {
      expect(screen.getByText(row)).toBeTruthy();
    }
    expect(screen.queryByText(/limit/i)).toBeNull();
    await user.click(screen.getByRole("button", { name: "let bluff act on my calls" }));

    // Verbatim: the server's signers, with its one policy.
    expect(onAddSigners).toHaveBeenCalledTimes(1);
    expect(onAddSigners).toHaveBeenCalledWith(GRANTS);
    expect(requests.some((r) => r.method === "POST" && r.path === "/api/setup/signer" && r.authorization === "Bearer mock-access-token")).toBe(true);

    await screen.findByRole("dialog", { name: "add funds" });
    await user.click(screen.getByRole("button", { name: "$50" }));
    await user.click(screen.getByRole("button", { name: "Add $50" }));
    expect(onApplePay).toHaveBeenCalledWith("50");
    expect(backend.wallet.balanceUsd).toBe("50.00");

    await heading("you're set.");
    expect(screen.getByText("back to the chat.")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("lets a member skip adding money", async () => {
    const { user } = renderApp("/setup", "signed-in");
    await user.click(await screen.findByRole("button", { name: "let bluff act on my calls" }));
    await user.click(await screen.findByRole("button", { name: "skip for now" }));
    await heading("you're set.");
  });

  it("refuses locally to add a signer with no policy", async () => {
    const onAddSigners = vi.fn();
    const { user, requests } = renderApp("/setup", "no-policy", { onAddSigners });
    await user.click(await screen.findByRole("button", { name: "let bluff act on my calls" }));
    expect((await screen.findByRole("alert")).textContent).toBe("bluff's setup isn't right yet. try again later.");
    expect(onAddSigners).not.toHaveBeenCalled();
    expect(requests.some((r) => r.path === "/api/setup/signer")).toBe(false);
  });

  it("replaces a signer under the wrong policy instead of adding a second one", async () => {
    const onRemoveSigners = vi.fn();
    const { user, backend } = renderApp("/setup", "mismatch", { onRemoveSigners });
    await user.click(await screen.findByRole("button", { name: "let bluff act on my calls" }));
    await screen.findByRole("dialog", { name: "add funds" });
    expect(onRemoveSigners).toHaveBeenCalledTimes(1);
    expect(backend.wallet.signers).toEqual(GRANTS);
  });

  it("says so when the server can't confirm the signer", async () => {
    const { user } = renderApp("/setup", "signed-in", {}, (r) => (r.path === "/api/setup/signer" ? 502 : undefined));
    await user.click(await screen.findByRole("button", { name: "let bluff act on my calls" }));
    expect((await screen.findByRole("alert")).textContent).toBe("couldn't reach bluff. try again.");
    expect(screen.getByRole("heading", { name: "bluff moves money only when you say so" })).toBeTruthy();
  });

  it("stays on sign in when the member backs out", async () => {
    const { user } = renderApp("/setup", "new", { onSignIn: () => false });
    await user.click(await screen.findByRole("button", { name: "sign in with your number" }));
    expect((await screen.findByRole("alert")).textContent).toBe("sign in didn't finish. try again.");
  });

  it("lands a member with bluff on but no money on add money", async () => {
    renderApp("/setup", "approved");
    expect(await screen.findByRole("dialog", { name: "add funds" })).toBeTruthy();
  });

  it("shows a fully set-up member done, with a link to access", async () => {
    renderApp("/setup", "returning");
    await heading("you're set.");
    expect(screen.getByRole("link", { name: "pause or remove bluff" }).getAttribute("href")).toBe("/access");
  });

  it("skips add money for a member who already has some", async () => {
    const { user } = renderApp("/setup", "funded");
    await user.click(await screen.findByRole("button", { name: "let bluff act on my calls" }));
    await heading("you're set.");
  });

  it("says bluff isn't set up yet before the server has its signer", async () => {
    renderApp("/setup", "not-ready");
    await heading("bluff isn't set up yet");
    expect(screen.queryByRole("button")).toBeNull();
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
