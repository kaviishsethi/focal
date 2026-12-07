// /demo's unified wallet bar, quick chips, tabs view, and inline wallet confirm button.
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DemoMessage, DemoStateResponse, DemoTabState } from "../src/public-api.ts";
import { Demo } from "../src/screens/Demo.tsx";

const emptyTab: DemoTabState = { balances: [], pendingSettlements: [], recentExpenses: [] };

function state(
  tab: DemoTabState | undefined,
  messages: DemoMessage[] = [],
  balances: Partial<Record<"sam" | "maya" | "dev" | "jo", string>> = {},
): DemoStateResponse {
  return {
    groupId: "demo-harbor-crew",
    members: (["sam", "maya", "dev", "jo"] as const).map((name) => ({
      id: name,
      name,
      balanceUsd: balances[name] ?? "250.00",
    })),
    messages,
    markets: { perps: [], events: [] },
    board: { groupId: "demo-harbor-crew", groupLabel: "harbor crew", updatedAt: 0, cardPngUrl: "", leaderboard: [], allTalk: [], rivalries: [], receipts: [] },
    ...(tab ? { tab } : {}),
  };
}

const owes: DemoTabState = {
  ...emptyTab,
  balances: [
    { from: "maya", fromHandle: "maya", to: "sam", toHandle: "sam", amountUsd: 21, amountLabel: "$21", days: 4, pendingUsd: 0 },
  ],
};

function setup(
  initial: DemoStateResponse,
  onPost?: (path: string, body: Record<string, unknown>) => { status: number; body: unknown },
) {
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ path, body });
      const reply = onPost ? onPost(path, body) : { status: 200, body: initial };
      return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify(initial), { status: 200, headers: { "content-type": "application/json" } });
  });
  render(<Demo />);
  return { posts, user: userEvent.setup() };
}

async function openTabs(user: ReturnType<typeof userEvent.setup>) {
  const tabs = await screen.findByRole("tablist", { name: "what focal is tracking" });
  await user.click(within(tabs).getByRole("tab", { name: "tabs" }));
}

describe("/demo tabs & unified wallet", () => {
  it("shows unified one-wallet quick chips including split, direct send, and tabs", async () => {
    setup(state(emptyTab));
    expect(await screen.findByRole("button", { name: /split 84 4 ways for dinner/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /send jo \$15 for coffee/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /“tabs”/ })).toBeTruthy();
  });

  it("says everyone's square when nobody owes anything", async () => {
    const { user } = setup(state(emptyTab));
    await openTabs(user);
    expect(screen.getByText("everyone's square.")).toBeTruthy();
  });

  it("lists who owes who, with how long it's been open", async () => {
    const { user } = setup(state(owes));
    await openTabs(user);
    expect(screen.getByText("maya owes sam")).toBeTruthy();
    expect(screen.getByText("$21")).toBeTruthy();
    expect(screen.getByText("4 days")).toBeTruthy();
  });

  async function talkAs(user: ReturnType<typeof userEvent.setup>, name: string) {
    await user.click(within(screen.getByRole("group", { name: "talking as" })).getByRole("button", { name: new RegExp(`^${name}`) }));
  }
  const payRow = () => screen.getByRole("button", { name: "pay: maya owes sam" });

  it("pays as the debtor on the first click when someone else is talking", async () => {
    const { user, posts } = setup(state(owes));
    await openTabs(user);
    await talkAs(user, "dev");
    await user.click(payRow());
    expect(posts).toEqual([{ path: "/api/demo/message", body: { memberId: "maya", text: "pay sam" } }]);
    expect(within(screen.getByRole("group", { name: "talking as" })).getByRole("button", { pressed: true }).textContent).toMatch(/^maya/);
  });

  it("pays as the debtor when the debtor is talking", async () => {
    const { user, posts } = setup(state(owes));
    await openTabs(user);
    await talkAs(user, "maya");
    await user.click(payRow());
    expect(posts).toEqual([{ path: "/api/demo/message", body: { memberId: "maya", text: "pay sam" } }]);
  });

  it("has the one owed say they were paid", async () => {
    const { user, posts } = setup(state(owes));
    await openTabs(user);
    await talkAs(user, "sam");
    await user.click(payRow());
    expect(posts).toEqual([{ path: "/api/demo/message", body: { memberId: "sam", text: "maya paid me" } }]);
  });

  it("nudges as whoever is talking, but never has the debtor nudge themself", async () => {
    const { user, posts } = setup(state(owes));
    await openTabs(user);
    await talkAs(user, "dev");
    await user.click(screen.getByRole("button", { name: "nudge maya" }));
    await talkAs(user, "maya");
    await user.click(screen.getByRole("button", { name: "nudge maya" }));
    expect(posts).toEqual([
      { path: "/api/demo/message", body: { memberId: "dev", text: "nudge maya" } },
      { path: "/api/demo/message", body: { memberId: "sam", text: "nudge maya" } },
    ]);
  });

  it("confirms a tab payment from focal's message and immediately updates both members' wallet balances", async () => {
    const ask: DemoMessage = {
      id: "m1", senderId: "bluff", senderName: "bluff", text: "maya, $21 to sam. 👍 or say confirm set_1 to send.", at: 0, reactions: [],
      payAction: { settlementId: "set_1", amountLabel: "$21", payer: "maya", payerHandle: "maya", payee: "sam", purpose: "tab", settled: false },
    };
    const afterPaid = state(
      emptyTab,
      [{ ...ask, payAction: { ...ask.payAction!, settled: true } }],
      { maya: "229.00", sam: "271.00" },
    );
    const { user, posts } = setup(state(owes, [ask]), () => ({ status: 200, body: afterPaid }));

    const bar = await screen.findByRole("group", { name: "talking as" });
    expect(within(bar).getByRole("button", { name: /maya/ }).textContent).toContain("$250");
    expect(within(bar).getByRole("button", { name: /sam/ }).textContent).toContain("$250");

    await user.click(screen.getByRole("button", { name: "👍 confirm $21 (wallet)" }));
    expect(posts).toEqual([{ path: "/api/demo/pay", body: { settlementId: "set_1" } }]);

    expect(((await screen.findByRole("button", { name: "paid $21" })) as HTMLButtonElement).disabled).toBe(true);
    expect(within(bar).getByRole("button", { name: /maya/ }).textContent).toContain("$229");
    expect(within(bar).getByRole("button", { name: /sam/ }).textContent).toContain("$271");
  });

  it("renders direct send copy and surfaces server insufficient-balance errors", async () => {
    const ask: DemoMessage = {
      id: "m2", senderId: "bluff", senderName: "bluff", text: "sam, $15 to jo for coffee. 👍 to send.", at: 0, reactions: [],
      payAction: { settlementId: "send_1", amountLabel: "$15", payer: "sam", payerHandle: "sam", payee: "jo", purpose: "send", settled: false },
    };
    const { user } = setup(state(emptyTab, [ask]), () => ({
      status: 409,
      body: { error: "not enough in your focal wallet (have $10.00, need $15)." },
    }));
    await user.click(await screen.findByRole("button", { name: "👍 send $15 from wallet" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not enough in your focal wallet (have $10.00, need $15).");
  });

  it("shows a completed direct send as sent", async () => {
    const ask: DemoMessage = {
      id: "m3", senderId: "bluff", senderName: "bluff", text: "sent. $15, sam to jo.", at: 0, reactions: [],
      payAction: { settlementId: "send_1", amountLabel: "$15", payer: "sam", payerHandle: "sam", payee: "jo", purpose: "send", settled: true },
    };
    setup(state(emptyTab, [ask]));
    expect(((await screen.findByRole("button", { name: "sent $15" })) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the payment readback visible above the confirm button when prefixed with a paper-mode line", async () => {
    const ask: DemoMessage = {
      id: "m4",
      senderId: "bluff",
      senderName: "bluff",
      text: "paper mode. no real money moves.\nmaya, $21 to sam from your focal wallet. 👍 to send.",
      at: 0,
      reactions: [],
      payAction: {
        settlementId: "set_paper",
        amountLabel: "$21",
        payer: "maya",
        payerHandle: "maya",
        payee: "sam",
        purpose: "tab",
        settled: false,
      },
    };
    setup(state(owes, [ask]));

    const button = await screen.findByRole("button", { name: "👍 confirm $21 (wallet)" });
    const bubble = button.previousElementSibling;
    expect(bubble?.classList.contains("dm-bubble")).toBe(true);
    expect(bubble?.textContent?.trim()).toBe("maya, $21 to sam from your focal wallet. 👍 to send.");
  });
});
