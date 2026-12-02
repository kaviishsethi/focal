import { describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { renderApp } from "./helpers.tsx";

const row = (name: string) => screen.getByText(name, { selector: ".person-name" }).parentElement!;

describe("split page", () => {
  it("shows the bill and everyone's share and status without sign-in", async () => {
    const { requests } = renderApp("/s/thai");
    expect(await screen.findByText("thai place")).toBeTruthy();
    expect(screen.getByText("$184 · paid by sam")).toBeTruthy();
    expect(within(row("sam")).getByText("paid the bill")).toBeTruthy();
    expect(within(row("jo")).getByText("paid")).toBeTruthy();
    expect(within(row("lee")).getByText("owes")).toBeTruthy();
    expect(within(row("lee")).getByText("$46")).toBeTruthy();
    expect(screen.queryByText("your share")).toBeNull();
    expect(screen.getByRole("button", { name: "Pay your share" })).toBeTruthy();
    expect(requests[0]).toEqual({ method: "GET", path: "/api/splits/thai", authorization: null });
  });

  it("shows your share after sign-in, then pays exactly that amount", async () => {
    const onSend = vi.fn();
    const { user } = renderApp("/s/thai", { balanceUsd: "50.00", onSend });
    await user.click(await screen.findByRole("button", { name: "Pay your share" }));
    expect((await screen.findByText("your share")).nextSibling?.textContent).toBe("$46");
    // Signing in only reveals the amount; the member taps again to pay.
    expect(onSend).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Pay $46" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]).toBeInstanceOf(Uint8Array);
    expect((await screen.findByRole("status")).textContent).toBe("paid $46 to sam.");
    expect(await screen.findByText("you're paid up.", undefined, { timeout: 3000 })).toBeTruthy();
  });

  it("becomes Add funds when the balance is short", async () => {
    const onSend = vi.fn();
    const { user } = renderApp("/s/thai", { signedIn: true, balanceUsd: "20.00", onSend });
    await user.click(await screen.findByRole("button", { name: "Add funds" }));
    const sheet = screen.getByRole("dialog", { name: "add funds" });
    expect(within(sheet).getByTestId("amount").textContent).toBe("$26");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("marks you paid another way", async () => {
    const { user, requests } = renderApp("/s/thai", { signedIn: true });
    await user.click(await screen.findByRole("button", { name: "paid another way" }));
    expect(await screen.findByText("you're paid up.")).toBeTruthy();
    expect(within(row("maya")).getByText("paid")).toBeTruthy();
    expect(requests.at(-1)).toEqual({
      method: "POST",
      path: "/api/splits/thai/paid-elsewhere",
      authorization: "Bearer mock-access-token",
    });
  });

  it("lists items with who had each", async () => {
    renderApp("/s/tacos", { signedIn: true });
    expect(await screen.findByRole("button", { name: "Pay $19.33" })).toBeTruthy();
    const guac = screen.getByText("guacamole").parentElement!;
    expect(within(guac).getByText("$9")).toBeTruthy();
    expect(within(guac).getByText("sam, maya, jo")).toBeTruthy();
  });

  it("shows a fully paid split without a button", async () => {
    renderApp("/s/settled");
    expect(await screen.findByText("everyone's paid.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows an inline error when paying fails", async () => {
    const { user } = renderApp("/s/thai", { signedIn: true }, (r) => (r.method === "POST" ? 500 : undefined));
    await user.click(await screen.findByRole("button", { name: "paid another way" }));
    expect((await screen.findByRole("alert")).textContent).toBe("couldn't reach bluff. try again.");
  });
});
