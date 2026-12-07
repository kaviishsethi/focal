// /demo's 1-on-1 DM: a belief becomes a researched portfolio, one confirm fills it, and portfolio/fold manage it.
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DemoStateResponse } from "../src/public-api.ts";
import { Demo } from "../src/screens/Demo.tsx";

const state: DemoStateResponse = {
  groupId: "demo-harbor-crew",
  members: (["sam", "maya", "dev", "jo"] as const).map((name) => ({
    id: name,
    name,
    balanceUsd: "250.00",
  })),
  messages: [],
  markets: { perps: [], events: [] },
  board: {
    groupId: "demo-harbor-crew",
    groupLabel: "harbor crew",
    updatedAt: 0,
    cardPngUrl: "",
    leaderboard: [],
    allTalk: [],
    rivalries: [],
    receipts: [],
  },
  tab: { balances: [], pendingSettlements: [], recentExpenses: [] },
};

function setup() {
  vi.stubGlobal("fetch", async () =>
    new Response(JSON.stringify(state), { status: 200, headers: { "content-type": "application/json" } }),
  );
  render(<Demo />);
  return userEvent.setup();
}

async function openDm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("tab", { name: "1-on-1 DM" }));
  await screen.findByRole("region", { name: "1-on-1 chat with focal" });
}

async function ask(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.type(screen.getByLabelText("message focal"), text);
  await user.click(screen.getByRole("button", { name: "send" }));
}

describe("/demo 1-on-1 DM investing", () => {
  it("switches to the private DM and back to the group chat", async () => {
    const user = setup();
    await openDm(user);

    expect(screen.getByText("private")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "talking as" })).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Group chat" }));
    expect(await screen.findByText("harbor crew")).toBeTruthy();
    expect(screen.getByRole("group", { name: "talking as" })).toBeTruthy();
  });

  it("turns a belief into a portfolio proposal with legs, equal weights, excluded names and the minimum", async () => {
    const user = setup();
    await openDm(user);

    await user.click(screen.getByRole("button", { name: /AI infra \+ Solana DeFi, no TSLA/ }));

    const card = await screen.findByLabelText("portfolio proposal");
    expect(within(card).getByText("AI infrastructure + Solana DeFi")).toBeTruthy();
    expect(within(card).getByText("equal weight · 5 holdings")).toBeTruthy();

    // A spot, a 1x perp and a prediction leg all show, each with its share.
    expect(within(card).getAllByText("spot · jupiter").length).toBeGreaterThan(0);
    expect(within(card).getByText("perp · phoenix 1x")).toBeTruthy();
    expect(within(card).getByText("prediction · jupiter")).toBeTruthy();
    expect(within(card).getAllByText("20%").length).toBe(5);

    // What the belief ruled out is said, not hidden, and the minimum is on the card.
    expect(within(card).getByText("left out")).toBeTruthy();
    expect(within(card).getByText("TSLA")).toBeTruthy();
    expect(within(card).getByText("excluded by your rule", { exact: false })).toBeTruthy();
    expect(within(card).getByText("min $25")).toBeTruthy();
  });

  it("fills on 'invest 100', shows the Solana receipt, then tracks and folds the position", async () => {
    const user = setup();
    await openDm(user);
    await user.click(screen.getByRole("button", { name: /AI infra \+ Solana DeFi, no TSLA/ }));

    const card = await screen.findByLabelText("portfolio proposal");
    await user.click(within(card).getByRole("button", { name: "invest 100" }));

    expect(await screen.findByText(/filled/)).toBeTruthy();
    expect(screen.getByText(/solana receipt · /)).toBeTruthy();
    expect(screen.getByText(/deployed · .*kept in USDC for fees/)).toBeTruthy();
    expect(within(card).getByRole("button", { name: "invested $100.00" })).toBeTruthy();
    expect((within(card).getByRole("button", { name: "invested $100.00" }) as HTMLButtonElement).disabled).toBe(true);

    await ask(user, "portfolio");
    expect(await screen.findByText(/portfolio · \$100\.00 in · \$/)).toBeTruthy();

    await ask(user, "fold");
    expect(await screen.findByText(/folded\. \$.* back to your wallet\./)).toBeTruthy();

    await ask(user, "portfolio");
    expect(await screen.findByText("nothing open. text me a belief and i'll build a portfolio.")).toBeTruthy();
  });

  it("reads a typed belief and leaves out every memecoin when the words say so", async () => {
    const user = setup();
    await openDm(user);
    await ask(user, "Solana ecosystem recovery, no memecoins");

    const card = await screen.findByLabelText("portfolio proposal");
    expect(within(card).getByText("Solana ecosystem recovery")).toBeTruthy();
    expect(within(card).getByText("BONK")).toBeTruthy();
    expect(within(card).getByText("WIF")).toBeTruthy();
    expect(within(card).queryByText("buy BONK · Bonk")).toBeNull();
  });

  it("refuses an amount under the card's minimum and keeps the wallet readback honest", async () => {
    const user = setup();
    await openDm(user);
    await user.click(screen.getByRole("button", { name: /Hedge a hawkish Fed with gold and rates/ }));

    await ask(user, "invest 10");
    expect(await screen.findByText("$10.00 is under the minimum for this one. invest 25 or more.")).toBeTruthy();

    await ask(user, "balance");
    expect(await screen.findByText("$250.00 in your wallet.")).toBeTruthy();
  });
});
