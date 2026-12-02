import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { renderApp } from "./helpers.tsx";

const button = (name: string) => screen.findByRole("button", { name });

describe("offer sheet", () => {
  it("renders the quote exactly, and viewing needs no sign-in", async () => {
    const { requests } = renderApp("/o/demo");
    const quote = await screen.findByText("lol jensen's cooking again, i'm not selling");
    expect(quote.textContent).toBe("lol jensen's cooking again, i'm not selling");
    expect(screen.getByText("bullish NVDA · a few weeks · medium")).toBeTruthy();
    expect(screen.getByText("long NVDA perp · $5")).toBeTruthy();
    expect(screen.getByText("gains if nvda goes up")).toBeTruthy();
    expect(screen.getByText("test prices from dec 2")).toBeTruthy();
    expect(requests).toEqual([{ method: "GET", path: "/api/offers/demo", authorization: null }]);
  });

  it("drops a leg and shows the re-quoted total", async () => {
    const { user, requests } = renderApp("/o/nvda");
    await user.click(await button("drop long NVDA perp · $4.92"));
    await waitFor(() => expect(screen.queryByText("long NVDA perp · $4.92")).toBeNull());
    expect(requests.at(-1)).toMatchObject({ method: "POST", path: "/api/offers/nvda/legs/nvda-perp/drop" });
    const totals = screen.getByText("total").parentElement!;
    expect(within(totals).getByText("$5")).toBeTruthy();
    // The last leg can't be dropped.
    expect(screen.queryByRole("button", { name: /^drop / })).toBeNull();
  });

  it("expands an event leg to show its market", async () => {
    const { user } = renderApp("/o/nvda");
    await user.click(await screen.findByText("yes · NVDA hits $176 by dec 31 · $5"));
    expect(screen.getByText("Will NVIDIA (NVDA) close at or above $176 on December 31, 2026?")).toBeTruthy();
    expect(screen.getByText("yes · 38¢")).toBeTruthy();
    expect(screen.getByText("closes dec 31, 9:00 pm")).toBeTruthy();
  });

  it("shows a no-side event leg", async () => {
    const { user } = renderApp("/o/fed-no");
    await user.click(await screen.findByText("no · fed cuts in january · $25"));
    expect(screen.getByText("no · 71¢")).toBeTruthy();
  });

  it("reads Call on paper in paper mode, never a live-looking Call", async () => {
    const { user, requests } = renderApp("/o/demo");
    await user.click(await button("Call on paper"));
    expect(screen.queryByRole("button", { name: "Call" })).toBeNull();
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "on paper. no money moved.");
    expect(await screen.findByText("called on paper.", undefined, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /call/i })).toBeNull();
    expect(requests.at(-1)).toEqual({
      method: "POST",
      path: "/api/offers/demo/call",
      authorization: "Bearer mock-access-token",
    });
  });

  it("does nothing when the member backs out of sign-in", async () => {
    const { user, requests } = renderApp("/o/demo", { onSignIn: () => false });
    await user.click(await button("Call on paper"));
    expect(requests.map((r) => r.method)).toEqual(["GET"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("becomes Add funds when the balance is short, and opens the sheet with the shortfall", async () => {
    const { user } = renderApp("/o/fed-no", { signedIn: true, balanceUsd: "20.00" });
    await user.click(await button("Add funds"));
    const sheet = screen.getByRole("dialog", { name: "add funds" });
    expect(within(sheet).getByTestId("amount").textContent).toBe("$5");
  });

  it("finds a short balance right after sign-in and goes straight to add funds", async () => {
    const { user, requests } = renderApp("/o/fed-no", { balanceUsd: "3.50" });
    await user.click(await button("Call"));
    const sheet = await screen.findByRole("dialog", { name: "add funds" });
    expect(within(sheet).getByTestId("amount").textContent).toBe("$21.50");
    expect(requests.some((r) => r.path.endsWith("/call"))).toBe(false);
  });

  it("shows no button on an expired offer", async () => {
    renderApp("/o/expired");
    expect(await screen.findByText("this offer expired.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows errors inline under the button", async () => {
    const { user } = renderApp("/o/demo", {}, (r) => (r.path.endsWith("/call") ? 500 : undefined));
    await user.click(await button("Call on paper"));
    expect((await screen.findByRole("alert")).textContent).toBe("couldn't reach bluff. try again.");
    expect(screen.getByRole("button", { name: "Call on paper" })).toBeTruthy();
  });

  it("says live calls aren't open yet when a live call comes back unbuilt", async () => {
    const { user } = renderApp("/o/nvda", { signedIn: true, balanceUsd: "20.00" });
    await user.click(await button("Call"));
    expect((await screen.findByRole("alert")).textContent).toBe("live calls aren't open yet.");
  });

  it("shows a drop failure inline", async () => {
    const { user } = renderApp("/o/nvda", {}, (r) => (r.path.endsWith("/drop") ? 409 : undefined));
    await user.click(await button("drop long NVDA perp · $4.92"));
    expect((await screen.findByRole("alert")).textContent).toBe("that's changed. reload and look again.");
    expect(screen.getByText("long NVDA perp · $4.92")).toBeTruthy();
  });
});
