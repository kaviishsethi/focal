import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { renderApp } from "./helpers.tsx";

const toggle = () => screen.findByRole("switch", { name: "focal can sign" });

describe("/access", () => {
  it("shows focal signing, with the footer note", async () => {
    renderApp("/access", "returning");
    expect(await screen.findByRole("heading", { level: 1, name: "Access" })).toBeTruthy();
    expect((await toggle()).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Acting on your confirmed calls.")).toBeTruthy();
    expect(screen.getByText("It only spends what you confirm.")).toBeTruthy();
    expect(screen.queryByText(/limit/i)).toBeNull();
  });

  it("pauses and resumes focal from the switch", async () => {
    const { user, requests } = renderApp("/access", "returning");
    await user.click(await toggle());
    expect(await screen.findByText("Paused. Nothing moves until you turn it back on.")).toBeTruthy();
    expect((await toggle()).getAttribute("aria-checked")).toBe("false");
    expect(requests.some((r) => r.method === "POST" && r.path === "/api/setup/pause")).toBe(true);

    await user.click(await toggle());
    expect(await screen.findByText("Acting on your confirmed calls.")).toBeTruthy();
    expect((await toggle()).getAttribute("aria-checked")).toBe("true");
    expect(requests.some((r) => r.method === "POST" && r.path === "/api/setup/resume")).toBe(true);
  });

  it("starts paused for a paused member", async () => {
    renderApp("/access", "paused");
    expect((await toggle()).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Paused. Nothing moves until you turn it back on.")).toBeTruthy();
  });

  it("asks before removing focal, and cancel keeps it", async () => {
    const onRemoveSigners = vi.fn();
    const { user } = renderApp("/access", "returning", { onRemoveSigners });
    await user.click(await screen.findByRole("button", { name: "Remove focal" }));
    const sheet = screen.getByRole("alertdialog", { name: "Remove focal?" });
    expect(within(sheet).getByText("You’ll need the setup link again before you can call.")).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onRemoveSigners).not.toHaveBeenCalled();
  });

  it("removes focal's signer, then has the server check it's gone", async () => {
    const onRemoveSigners = vi.fn();
    const { user, requests, backend } = renderApp("/access", "returning", { onRemoveSigners });
    await user.click(await screen.findByRole("button", { name: "Remove focal" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove focal" }));

    expect(await screen.findByText("Off. focal isn’t connected to your wallet.")).toBeTruthy();
    const off = await toggle();
    expect(off.getAttribute("aria-checked")).toBe("false");
    expect(off).toHaveProperty("disabled", true);
    expect(onRemoveSigners).toHaveBeenCalledTimes(1);
    expect(backend.wallet.signers).toEqual([]);
    expect(requests.filter((r) => r.method === "POST").map((r) => r.path)).toEqual(["/api/setup/revoked"]);
    expect(screen.getByRole("link", { name: "Set up focal" }).getAttribute("href")).toBe("/setup");
  });

  it("says so when the server still sees the signer", async () => {
    const { user } = renderApp("/access", "returning", {}, (r) => (r.path === "/api/setup/revoked" ? 409 : undefined));
    await user.click(await screen.findByRole("button", { name: "Remove focal" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove focal" }));
    expect((await screen.findByRole("alert")).textContent).toBe("That didn’t take. Try again.");
  });

  it("opens Privy's key export for the active wallet, sending nothing to focal", async () => {
    const onExportWallet = vi.fn();
    const { user, requests } = renderApp("/access", "returning", { onExportWallet });
    await user.click(await screen.findByRole("button", { name: "Export private key" }));
    expect(onExportWallet).toHaveBeenCalledTimes(1);
    expect(onExportWallet.mock.calls[0]?.[0]).toBeTruthy();
    expect(requests.filter((r) => r.method === "POST")).toEqual([]);
  });

  it("signs the member in first", async () => {
    const { user } = renderApp("/access", "new");
    await user.click(await screen.findByRole("button", { name: "Sign in with your number" }));
    expect((await toggle()).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Off. focal isn’t connected to your wallet.")).toBeTruthy();
  });
});
