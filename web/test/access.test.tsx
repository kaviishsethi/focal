import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { renderApp } from "./helpers.tsx";

const card = () => within(screen.getByRole("group", { name: "bluff" }));

describe("/access", () => {
  it("shows bluff on, with the footer note", async () => {
    renderApp("/access", "returning");
    await screen.findByRole("group", { name: "bluff" });
    expect(card().getByText("on")).toBeTruthy();
    expect(screen.getByText("bluff acts on your confirmed calls, fades, and folds. it never spends past the amount you confirm.")).toBeTruthy();
    expect(screen.queryByText(/limit/i)).toBeNull();
  });

  it("pauses and resumes bluff", async () => {
    const { user, requests } = renderApp("/access", "returning");
    await user.click(await screen.findByRole("button", { name: "pause" }));
    expect(await card().findByText("paused")).toBeTruthy();
    expect(requests.some((r) => r.method === "POST" && r.path === "/api/setup/pause")).toBe(true);

    await user.click(screen.getByRole("button", { name: "resume" }));
    expect(await card().findByText("on")).toBeTruthy();
    expect(requests.some((r) => r.method === "POST" && r.path === "/api/setup/resume")).toBe(true);
  });

  it("starts paused for a paused member", async () => {
    renderApp("/access", "paused");
    expect(await screen.findByRole("button", { name: "resume" })).toBeTruthy();
    expect(card().getByText("paused")).toBeTruthy();
  });

  it("asks before removing bluff, and cancel keeps it", async () => {
    const onRemoveSigners = vi.fn();
    const { user } = renderApp("/access", "returning", { onRemoveSigners });
    await user.click(await screen.findByRole("button", { name: "remove bluff" }));
    const sheet = screen.getByRole("alertdialog", { name: "remove bluff?" });
    expect(within(sheet).getByText("you'll need the setup link again before you can call.")).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onRemoveSigners).not.toHaveBeenCalled();
  });

  it("removes bluff's signer, then has the server check it's gone", async () => {
    const onRemoveSigners = vi.fn();
    const { user, requests, backend } = renderApp("/access", "returning", { onRemoveSigners });
    await user.click(await screen.findByRole("button", { name: "remove bluff" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "remove bluff" }));

    expect(await card().findByText("off")).toBeTruthy();
    expect(onRemoveSigners).toHaveBeenCalledTimes(1);
    expect(backend.wallet.signers).toEqual([]);
    expect(requests.filter((r) => r.method === "POST").map((r) => r.path)).toEqual(["/api/setup/revoked"]);
    expect(screen.queryByRole("button", { name: "pause" })).toBeNull();
    expect(screen.getByRole("link", { name: "set up bluff" }).getAttribute("href")).toBe("/setup");
  });

  it("says so when the server still sees the signer", async () => {
    const { user } = renderApp("/access", "returning", {}, (r) => (r.path === "/api/setup/revoked" ? 409 : undefined));
    await user.click(await screen.findByRole("button", { name: "remove bluff" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "remove bluff" }));
    expect((await screen.findByRole("alert")).textContent).toBe("that didn't take. try again.");
  });

  it("signs the member in first", async () => {
    const { user } = renderApp("/access", "new");
    await user.click(await screen.findByRole("button", { name: "sign in with your number" }));
    expect(await screen.findByRole("group", { name: "bluff" })).toBeTruthy();
    expect(card().getByText("off")).toBeTruthy();
  });
});
