// The board, a member's profile and a receipt: the record ranked with links that keep the share key, a profile that
// finds its member by ID and never by name, a receipt that leads with its verdict, one call to action only when
// there's somewhere real to send people, and pages that still work for an older server with none of the new fields.
import { createHash, webcrypto } from "node:crypto";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import type { Grading, PublicBoardResponse, PublicReceiptResponse } from "../src/public-api.ts";

const now = Date.UTC(2026, 11, 5, 15);
const grading = (status: Grading["status"], extra: Partial<Grading> = {}): Grading => ({
  status, marketId: "jup-fed-dec", title: "fed cuts in december", side: "yes", cutoffAt: Date.UTC(2026, 11, 17), ruleVersion: 1, ...extra,
});

const legacyBoard: PublicBoardResponse = {
  groupId: "g1",
  groupLabel: "friends chat",
  updatedAt: now,
  cardPngUrl: "/api/groups/g1/card.png?k=key1",
  leaderboard: [{ name: "ava", pnlLabel: "+$12.40", pnlDirection: "up", volumeLabel: "$40", openCount: 1, closedCount: 2, hitRatePct: 67, beliefsLogged: 3 }],
  allTalk: [],
  rivalries: [],
  receipts: [
    { beliefId: "b1", shortHash: "aaa111", memberName: "sam", quote: "fed cuts in december", status: "stamped", explorerUrl: null, beliefAt: now - 60_000, url: "/r/aaa111" },
    { beliefId: "b2", shortHash: "bbb222", memberName: "sam 2", quote: "sol to 300", status: "local", explorerUrl: null, beliefAt: now - 120_000, url: "/r/bbb222" },
  ],
};

const board: PublicBoardResponse = {
  ...legacyBoard,
  standings: [
    { memberId: "m-sam", name: "sam", wins: 7, losses: 3, accuracyPct: 70, streak: 3 },
    { memberId: "m-sam2", name: "sam 2", wins: 2, losses: 4, accuracyPct: 33.3, streak: -2 },
  ],
  receipts: [
    { ...legacyBoard.receipts[0]!, memberId: "m-sam", verdict: grading("right", { result: "yes", gradedAt: now }) },
    { ...legacyBoard.receipts[1]!, memberId: "m-sam2", verdict: grading("pending") },
  ],
};

const receipt: PublicReceiptResponse = {
  beliefId: "b1",
  groupId: "g1",
  memberName: "sam",
  quote: "fed cuts in december",
  kind: "event",
  subject: null,
  direction: null,
  claim: "fed cuts in december",
  stance: "yes",
  horizon: "by dec 17",
  confidence: "high",
  beliefAt: now - 60_000,
  commitmentHash: "ab".repeat(32),
  memoText: `focal:v1:${"ab".repeat(32)}`,
  status: "local",
  signature: null,
  signerAddress: null,
  explorerUrl: null,
  stampedAt: null,
  hashValid: true,
  onChainVerified: null,
  canonicalPayloadJson: null,
  cardPngUrl: "/api/receipts/aaa111/card.png",
  trade: { status: "open", legs: [{ label: "yes on fed cuts", amountLabel: "$10.00" }], pnlLabel: null, pnlDirection: "flat" },
};

/** Answers each GET by its path and query; anything else is a 404. */
function serve(routes: Record<string, unknown>) {
  const seen: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    seen.push(input);
    const body = routes[input];
    return body === undefined
      ? new Response(JSON.stringify({ error: "not found" }), { status: 404 })
      : new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
  return seen;
}

describe("the board", () => {
  it("ranks the record with W–L, a signed streak and accuracy, each row a profile link that keeps the key", async () => {
    const seen = serve({ "/api/groups/g1/board?k=key1": board });
    render(<App path="/g/g1?k=key1" />);
    const record = await screen.findByRole("region", { name: "the record" });
    const first = within(record).getByRole("link", { name: "1. sam: 7–3, 70% right, 3 right in a row" });
    expect(first.getAttribute("href")).toBe("/g/g1/member/m-sam?k=key1");
    const second = within(record).getByRole("link", { name: "2. sam 2: 2–4, 33% right, 2 wrong in a row" });
    expect(second.getAttribute("href")).toBe("/g/g1/member/m-sam2?k=key1");
    expect(within(second).getAllByText("▼ −2").length).toBeGreaterThan(0);
    expect(seen).toEqual(["/api/groups/g1/board?k=key1"]);
  });

  it("says where money comes from, and shows each receipt's verdict", async () => {
    serve({ "/api/groups/g1/board?k=key1": board });
    render(<App path="/g/g1?k=key1" />);
    const money = await screen.findByRole("region", { name: "money down" });
    expect(within(money).getByText(/p&l on baskets members called through focal/)).toBeTruthy();
    expect(within(money).getByText("▲ +$12.40")).toBeTruthy();
    const receipts = screen.getByRole("region", { name: "recent receipts" });
    const links = within(receipts).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/r/aaa111", "/r/bbb222"]);
    expect(within(links[0]!).getByText("right")).toBeTruthy();
    expect(within(links[1]!).getByText("pending")).toBeTruthy();
  });

  it("offers Telegram only with a link, and nothing for a real group without one", async () => {
    serve({ "/api/groups/g1/board?k=key1": { ...board, telegramUrl: "https://t.me/+abc" } });
    const first = render(<App path="/g/g1?k=key1" />);
    expect(await screen.findByText("Make your call in Telegram.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Telegram" }).getAttribute("href")).toBe("https://t.me/+abc");
    first.unmount();

    serve({ "/api/groups/g1/board?k=key1": { ...board, telegramUrl: "javascript:alert(1)" } });
    render(<App path="/g/g1?k=key1" />);
    await screen.findByRole("region", { name: "the record" });
    expect(screen.queryByText("Make your call in Telegram.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open Telegram" })).toBeNull();
      });

  it("still shows an older server's board without the record", async () => {
    serve({ "/api/groups/g1/board?k=key1": legacyBoard });
    render(<App path="/g/g1?k=key1" />);
    expect(await screen.findByRole("region", { name: "money down" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "the record" })).toBeNull();
    expect(within(screen.getByRole("region", { name: "recent receipts" })).getAllByRole("link")).toHaveLength(2);
  });

  it("says so when nothing's graded yet", async () => {
    serve({ "/api/groups/g1/board?k=key1": { ...board, standings: [] } });
    render(<App path="/g/g1?k=key1" />);
    expect(await screen.findByText(/no graded calls yet/)).toBeTruthy();
  });

  it("shows a missing board, and loads it again on retry", async () => {
    serve({});
    render(<App path="/g/g1?k=wrong" />);
    expect(await screen.findByText(/doesn't exist, or the link is missing its key/)).toBeTruthy();
    serve({ "/api/groups/g1/board?k=wrong": board });
    await userEvent.setup().click(screen.getByRole("button", { name: "try again" }));
    expect(await screen.findByRole("region", { name: "the record" })).toBeTruthy();
  });
});

describe("a member's profile", () => {
  it("finds the member by ID, not by name, and lists only their receipts", async () => {
    const seen = serve({ "/api/groups/g1/board?k=key1&member=m-sam2": board });
    render(<App path="/g/g1/member/m-sam2?k=key1" />);
    expect(await screen.findByRole("heading", { level: 1, name: "sam 2" })).toBeTruthy();
    expect(screen.getByText("#2 of 2 in friends chat")).toBeTruthy();
    expect(screen.getByText("2–4")).toBeTruthy();
    expect(screen.getByText("33%")).toBeTruthy();
    expect(screen.getByLabelText("2 wrong in a row").textContent).toBe("▼ −2");
    const receipts = screen.getByRole("region", { name: "receipts in this group" });
    expect(within(receipts).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/r/bbb222"]);
    expect(screen.getByRole("link", { name: "← friends chat" }).getAttribute("href")).toBe("/g/g1?k=key1");
    expect(seen).toEqual(["/api/groups/g1/board?k=key1&member=m-sam2"]);
  });

  it("never matches a receipt by name when the receipts carry no member ID", async () => {
    serve({ "/api/groups/g1/board?k=key1&member=m-sam": { ...board, receipts: legacyBoard.receipts } });
    render(<App path="/g/g1/member/m-sam?k=key1" />);
    expect(await screen.findByRole("heading", { level: 1, name: "sam" })).toBeTruthy();
    expect(screen.getByText("no receipts from sam on this board yet.")).toBeTruthy();
  });

  it("says nobody's there for an unknown ID, or on an older server's board", async () => {
    serve({ "/api/groups/g1/board?k=key1&member=m-nobody": board });
    const first = render(<App path="/g/g1/member/m-nobody?k=key1" />);
    expect(await screen.findByText("no member here")).toBeTruthy();
    first.unmount();
    serve({ "/api/groups/g1/board?k=key1&member=m-sam": legacyBoard });
    render(<App path="/g/g1/member/m-sam?k=key1" />);
    expect(await screen.findByText("no member here")).toBeTruthy();
  });
});

describe("a receipt", () => {
  it.each(["focal:v1:", "focal:v1:"])("verifies the payload in the browser with memo prefix %s", async (prefix) => {
    vi.stubGlobal("crypto", webcrypto);
    const canonicalPayloadJson = '{"version":2}';
    const commitmentHash = createHash("sha256").update(canonicalPayloadJson).digest("hex");
    serve({
      "/api/receipts/aaa111": {
        ...receipt, canonicalPayloadJson, commitmentHash, memoText: prefix + commitmentHash,
      },
    });
    render(<App path="/r/aaa111" />);
    expect(await screen.findByText("Verified locally")).toBeTruthy();
  });

  it("leads with the verdict, then the words, the market and the position", async () => {
    serve({ "/api/receipts/aaa111": { ...receipt, verdict: grading("right", { result: "yes", gradedAt: now }), trade: { ...receipt.trade!, paper: true } } });
    render(<App path="/r/aaa111" />);
    const word = await screen.findByRole("heading", { level: 1, name: "right" });
    expect(screen.getByText("sam said yes on “fed cuts in december”. resolved yes.")).toBeTruthy();
    const market = screen.getByRole("region", { name: "The market" });
    expect(within(market).getByText("fed cuts in december")).toBeTruthy();
    expect(within(market).getByText("jup-fed-dec")).toBeTruthy();
    expect(within(market).getByText(/^yes · graded /)).toBeTruthy();
    const position = screen.getByRole("region", { name: "The position" });
    expect(within(position).queryByText("Paper · no real money")).toBeNull();
    // The verdict comes before the quote in reading order.
    const quote = screen.getByText("“fed cuts in december”");
    expect(word.compareDocumentPosition(quote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says when a pending call grades, and claims no stamp or wallet it doesn't have", async () => {
    serve({ "/api/receipts/aaa111": { ...receipt, verdict: grading("pending") } });
    render(<App path="/r/aaa111" />);
    expect(await screen.findByRole("heading", { level: 1, name: "pending" })).toBeTruthy();
    expect(screen.getByText(/grades after/)).toBeTruthy();
    expect(screen.getByText("Not yet")).toBeTruthy();
    expect(screen.getAllByText("Not stamped yet").length).toBeGreaterThan(0);
    expect(screen.queryByText(/verified on solana/i)).toBeNull();
    expect(screen.queryByText(/own wallet/)).toBeNull();
    expect(screen.queryByText("Paper · no real money")).toBeNull();
  });

  it("keeps an older receipt's quote-first page, its download and copy link", async () => {
    serve({ "/api/receipts/aaa111": receipt });
    // After userEvent's setup, which puts its own clipboard in place.
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<App path="/r/aaa111" />);
    expect(await screen.findByText("“fed cuts in december”")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "The market" })).toBeNull();
    expect(screen.getByRole("link", { name: "Download card" }).getAttribute("href")).toBe("/api/receipts/aaa111/card.png");
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Link copied" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Solana verification" })).toBeTruthy();
  });

  it("offers Telegram from the receipt only with a link", async () => {
    serve({ "/api/receipts/aaa111": { ...receipt, telegramUrl: "https://t.me/+abc" } });
    render(<App path="/r/aaa111" />);
    expect((await screen.findByRole("link", { name: "Open Telegram" })).getAttribute("href")).toBe("https://t.me/+abc");
  });
});
