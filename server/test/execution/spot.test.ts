// Spot execution end to end, through the real guard and signer (fakes.ts stands in for Privy, the chain and Jupiter's
// swap build): a call's spot leg is one sponsored USDC→token swap inside its reservation, a fold sells it back on a
// zero reservation, and a build that strays from the request is refused before Privy sees it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decideOffer, sizeBasket, tokensFor } from "../../src/basket/index.ts";
import type { Basket, Catalog, PriceBelief, SpotLeg } from "../../src/basket/index.ts";
import type { BasketClose } from "../../src/bot/executor.ts";
import { closeLiveBasket, closeRef } from "../../src/execution/close.ts";
import type { CloseDeps } from "../../src/execution/close.ts";
import { lamportsNeeded, plan } from "../../src/execution/plan.ts";
import type { ChainFacts } from "../../src/execution/plan.ts";
import { executionConfig } from "../../src/execution/config.ts";
import { LiveExecutor } from "../../src/execution/run.ts";
import type { LiveDeps, Quotes } from "../../src/execution/run.ts";
import { buildSpotBuy, buildSpotSell, buyQuoteHolds, jupiterSpotSwapApi, sellQuoteHolds } from "../../src/execution/spot.ts";
import type { SpotSwapApi } from "../../src/execution/spot.ts";
import { ExecutionStorage } from "../../src/execution/storage.ts";
import { SPOT_TOKENS } from "../../src/venues/spot.ts";
import { ASSOCIATED_TOKEN_PROGRAM, JUPITER_SWAP_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from "../../src/wallets/policy.ts";
import { associatedTokenAccount, createSigner } from "../../src/wallets/sign.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import { fakePrivy } from "../wallets/helpers.ts";
import { ASSET_IDS, catalog, fakeChain, fakeJupiter, fakePhoenix, fakeSpotSwap, fakeSwap, now, NONE, spotFill, TAKER } from "./fakes.ts";

const HANDLE = "+14155552671";
const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const SOL = "So11111111111111111111111111111111111111112";
const WIF_PRICE = 1_234_500n;
const AMOUNT = 20_000_000n;
const ATTACKER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

const spotCatalog: Catalog = {
  ...catalog, asOf: now,
  spots: SPOT_TOKENS.map((token) => ({ ...token, priceMicros: token.mint === WIF ? WIF_PRICE : token.mint === SOL ? 72_540_000n : null })),
};
const belief: PriceBelief = {
  kind: "price", id: "belief", groupId: "demo", memberId: "sam", messageIds: ["sam-1"], quote: "wif sends", subject: "dogwifhat",
  ticker: "WIF", assetClass: "crypto", direction: "up", horizon: "weeks", confidence: "high", tell: null, at: now,
};
const spotCard: Basket = (() => {
  const decision = decideOffer(belief, [], spotCatalog, now);
  if (decision.kind !== "offer") throw new Error(`no offer: ${decision.reason}`);
  return decision.basket;
})();
const spotQuotes: Quotes = { forTime: () => spotCatalog, refreshMarkets: async () => new Map() };

let dir: string;
let db: DatabaseSync;
let wallets: WalletStorage;
let execution: ExecutionStorage;
let privy: ReturnType<typeof fakePrivy>;
let chain: ReturnType<typeof fakeChain>;
let clock: number;
const logger = { warn: vi.fn(), info: vi.fn() };

const signer = () => createSigner({ storage: wallets, privy: privy.sdk, authorizationKey: "test-key", logger, now: () => clock });

/** A transaction's compiled v0 message. */
function decoded(transaction: string) {
  const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(transaction));
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  if (message.version === 1) throw new Error("v0 only");
  return message;
}

/** The programs of the transaction Privy was asked to send. */
function sent(call = 0) {
  const { transaction } = privy.signAndSendTransaction.mock.calls[call]![1] as { transaction: string };
  const message = decoded(transaction);
  return { message, programs: message.instructions.map((ix) => message.staticAccounts[ix.programAddressIndex] as string) };
}

const reserved = (confirmationId: number) =>
  db.prepare("SELECT amount_micros AS amount, state FROM money_reservations WHERE confirmation_id = ? ORDER BY id").all(confirmationId)
    .map((r) => ({ amount: BigInt(r.amount as number), state: String(r.state) }));

/** A build edited after Jupiter's: what a compromised or buggy API would hand back. */
const tampered = (edit: (build: Awaited<ReturnType<SpotSwapApi>>) => Awaited<ReturnType<SpotSwapApi>>): SpotSwapApi =>
  async (request) => edit(await fakeSpotSwap(request));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bluff-spot-"));
  db = new DatabaseSync(join(dir, "bluff.sqlite"));
  wallets = new WalletStorage(db);
  wallets.saveMember({ handle: HANDLE, privyUserId: "did:privy:m", walletId: "wallet_member", address: TAKER }, now);
  wallets.setSigner(HANDLE, "active", now);
  execution = new ExecutionStorage(db);
  db.exec("CREATE TABLE IF NOT EXISTS offers (id TEXT PRIMARY KEY, basket TEXT NOT NULL)");
  privy = fakePrivy();
  let sends = 0;
  privy.signAndSendTransaction.mockImplementation(async () => ({ hash: `sig-${++sends}` }));
  chain = fakeChain();
  // SOL to spare: a spot call needs no gas swap.
  chain.state.lamports = [50_000_000n];
  spotFill.prices = new Map([[WIF, WIF_PRICE], [SOL, 72_540_000n]]);
  spotFill.slipBps = 0n;
  fakeSpotSwap.mockClear();
  clock = now;
  logger.warn.mockClear();
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("buildSpotBuy and buildSpotSell", () => {
  it("builds exactly the request for the member: one created account, route_v2, no cleanup, both mints static", async () => {
    const built = await buildSpotBuy({ api: fakeSpotSwap, chain: chain.chain, member: TAKER, mint: WIF, usdcMicros: AMOUNT });
    expect(fakeSpotSwap).toHaveBeenCalledWith({ inputMint: USDC_MINT, outputMint: WIF, amount: AMOUNT, taker: TAKER });
    expect(built.inAmount).toBe(AMOUNT);
    expect(built.outAmount).toBe(tokensFor(AMOUNT, WIF_PRICE, 6));
    const message = decoded(built.transaction);
    const statics = message.staticAccounts as string[];
    const programs = message.instructions.map((ix) => statics[ix.programAddressIndex]);
    expect(programs.filter((p) => p !== "ComputeBudget111111111111111111111111111111")).toEqual([ASSOCIATED_TOKEN_PROGRAM, JUPITER_SWAP_PROGRAM]);
    expect(programs).not.toContain(TOKEN_PROGRAM);
    expect(statics[0]).toBe(TAKER);
    for (const account of [USDC_MINT, WIF, await associatedTokenAccount(TAKER, USDC_MINT), await associatedTokenAccount(TAKER, WIF)]) {
      expect(statics).toContain(account);
    }
  });

  it("sells exactly the tokens asked, back into USDC", async () => {
    const built = await buildSpotSell({ api: fakeSpotSwap, chain: chain.chain, member: TAKER, mint: WIF, tokensAtomic: 16_000_000n });
    expect(fakeSpotSwap).toHaveBeenCalledWith({ inputMint: WIF, outputMint: USDC_MINT, amount: 16_000_000n, taker: TAKER });
    expect(built.outAmount).toBe(16_000_000n * WIF_PRICE / 1_000_000n);
  });

  it.each([
    ["USDC itself", USDC_MINT, AMOUNT],
    ["a mint off the list", "Ce11ULhGx4MnjVJq5vm1nYEsA9ohJ3ZAvAvwJA5PGBcN", AMOUNT],
    ["nothing", WIF, 0n],
  ])("refuses to build a buy of %s, asking Jupiter nothing", async (_name, mint, usdcMicros) => {
    await expect(buildSpotBuy({ api: fakeSpotSwap, chain: chain.chain, member: TAKER, mint, usdcMicros })).rejects.toThrow();
    await expect(buildSpotSell({ api: fakeSpotSwap, chain: chain.chain, member: TAKER, mint, tokensAtomic: usdcMicros })).rejects.toThrow();
    expect(fakeSpotSwap).not.toHaveBeenCalled();
  });

  it.each([
    ["other mints", tampered((b) => ({ ...b, outputMint: SOL })), /other mints/],
    ["another amount", tampered((b) => ({ ...b, inAmount: String(BigInt(b.inAmount) + 1n) })), /different amount/],
    ["another program", tampered((b) => ({ ...b, swapInstruction: { ...b.swapInstruction, programId: ATTACKER } })), /another program/],
    ["a setup that isn't an account creation", tampered((b) => ({ ...b, setupInstructions: [{ ...b.setupInstructions[0]!, programId: TOKEN_PROGRAM }] })), /setup/i],
    ["a cleanup", tampered((b) => ({ ...b, cleanupInstruction: b.setupInstructions[0]! })), /cleanup/i],
  ])("refuses a build with %s", async (_name, api, error) => {
    await expect(buildSpotBuy({ api, chain: chain.chain, member: TAKER, mint: WIF, usdcMicros: AMOUNT })).rejects.toThrow(error);
  });
});

describe("the quote checks", () => {
  const leg = { usdcMicros: AMOUNT, entryPriceMicros: WIF_PRICE, decimals: 6 };
  const tolerance = executionConfig.spot.quoteToleranceBps;
  // The fewest tokens a buy may get: the leg's USDC at a micro-dollar over its (rounded-down) price, less the tolerance.
  const floor = tokensFor(AMOUNT, WIF_PRICE + 1n, 6) * (10_000n - tolerance) / 10_000n;

  it("holds a buy at its floor, and refuses one token short", () => {
    expect(buyQuoteHolds(leg, floor)).toBe(true);
    expect(buyQuoteHolds(leg, floor - 1n)).toBe(false);
    expect(buyQuoteHolds(leg, tokensFor(AMOUNT, WIF_PRICE, 6))).toBe(true);
  });

  it("holds a sale at the tokens' worth less the tolerance, and refuses a micro-dollar under", () => {
    const worth = 16_000_000n * WIF_PRICE / 1_000_000n;
    const least = worth * (10_000n - tolerance) / 10_000n;
    expect(sellQuoteHolds(16_000_000n, WIF_PRICE, 6, least)).toBe(true);
    expect(sellQuoteHolds(16_000_000n, WIF_PRICE, 6, least - 1n)).toBe(false);
  });
});

describe("jupiterSpotSwapApi", () => {
  it("asks /swap/v2/build for exactly the request, wrapped SOL left wrapped, keyed when set", async () => {
    const build = await fakeSpotSwap({ inputMint: USDC_MINT, outputMint: WIF, amount: AMOUNT, taker: TAKER });
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(build));
    const api = jupiterSpotSwapApi(fetcher, "mock-key");
    expect(await api({ inputMint: USDC_MINT, outputMint: WIF, amount: AMOUNT, taker: TAKER })).toMatchObject({ inputMint: USDC_MINT, outputMint: WIF });
    const [input, init] = fetcher.mock.calls[0]!;
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe(executionConfig.jupiter.swapBuild);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      inputMint: USDC_MINT, outputMint: WIF, amount: String(AMOUNT), slippageBps: String(executionConfig.spot.slippageBps), taker: TAKER,
      wrapAndUnwrapSol: "false",
    });
    expect(new Headers(init?.headers).get("x-api-key")).toBe("mock-key");
    expect(init?.redirect).toBe("error");
  });

  it("throws on a failed response or one that isn't a swap build", async () => {
    await expect(jupiterSpotSwapApi(async () => new Response(null, { status: 429 }), "")({ inputMint: USDC_MINT, outputMint: WIF, amount: 1n, taker: TAKER }))
      .rejects.toThrow(/429/);
    await expect(jupiterSpotSwapApi(async () => Response.json({ inputMint: USDC_MINT }), "")({ inputMint: USDC_MINT, outputMint: WIF, amount: 1n, taker: TAKER }))
      .rejects.toThrow();
  });
});

describe("planning a spot leg", () => {
  const facts = (override: Partial<ChainFacts> = {}): ChainFacts => ({
    lamports: 50_000_000n, usdcMicros: 100_000_000n, phoenixCross: true, phusdAccount: true, children: [], eventPositions: new Set(),
    solQuote: { usdcMicros: 1_000_000n, lamports: 13_757_844n }, assetIds: ASSET_IDS, ...override,
  });

  it("is one swap of the leg's whole share, after any gas, with the token's account paid for once", () => {
    const result = plan(spotCard, AMOUNT, facts());
    if (result.kind !== "plan") throw new Error(result.kind);
    expect(result.steps.map((s) => [s.kind, s.usdcMicros])).toEqual([["jupiter_spot_buy", AMOUNT]]);
    expect(result.steps[0]).toMatchObject({ legIndex: 0, newAccount: true, leg: { mint: WIF } });
    const { lamports } = executionConfig;
    expect(lamportsNeeded(spotCard, facts())).toBe(lamports.floor + lamports.tokenAccount);
    expect(lamportsNeeded(spotCard, facts({ spotAccounts: new Set([WIF]) }))).toBe(lamports.floor);
    const held = plan(spotCard, AMOUNT, facts({ spotAccounts: new Set([WIF]) }));
    expect(held.kind === "plan" && held.steps[0]).toMatchObject({ newAccount: false });
  });

  it("puts a first call's gas inside the amount, the spot leg spending the rest in whole cents", () => {
    const result = plan(spotCard, AMOUNT, facts({ lamports: 0n }));
    if (result.kind !== "plan") throw new Error(result.kind);
    expect(result.steps.map((s) => s.kind)).toEqual(["gas", "jupiter_spot_buy"]);
    const total = result.steps.reduce((sum, step) => sum + step.usdcMicros, 0n);
    expect(total).toBeLessThanOrEqual(AMOUNT);
    expect(result.steps[1]!.usdcMicros % 10_000n).toBe(0n);
    expect(AMOUNT - total).toBeLessThan(10_000n);
  });

  it("says the minimum and the funds it needs", () => {
    expect(plan(spotCard, 999_999n, facts())).toEqual({ kind: "too_small", minimumMicros: 1_000_000n });
    expect(plan(spotCard, AMOUNT, facts({ usdcMicros: AMOUNT - 1n }))).toEqual({ kind: "insufficient_funds" });
  });
});

describe("a live spot call", () => {
  function executor(override: Partial<LiveDeps> = {}) {
    return new LiveExecutor({
      db, wallets, execution, basket: () => spotCard, chain: chain.chain, phoenix: fakePhoenix(), jupiter: fakeJupiter(TAKER, () => ({}) as never).jupiter,
      swap: fakeSwap, spotSwap: fakeSpotSwap, quotes: spotQuotes, signer: signer(),
      findSent: vi.fn(async () => null), actionReceipt: vi.fn(async () => ({ status: "pending", signatures: [] })),
      now: () => clock, sleep: async (ms) => { clock += ms; }, logger, ...override,
    });
  }

  function call(amountMicros = AMOUNT) {
    const { id } = wallets.recordConfirmation({ handle: HANDLE, kind: "basket", ref: "offer-1", amountMicros, eventId: `evt-${Math.random()}`, at: clock });
    return { groupId: "g", offerId: "offer-1", handle: HANDLE, amountMicros, confirmationId: id, resumed: false };
  }

  it("buys the token in one sponsored swap inside its reservation, and records what Jupiter quoted", async () => {
    const basketCall = call();
    const outcome = await executor().callBasket(basketCall);
    expect(outcome.kind).toBe("done");
    expect(execution.steps(basketCall.confirmationId).map((s) => [s.kind, s.landing])).toEqual([["jupiter_spot_buy", "landed"]]);
    expect(reserved(basketCall.confirmationId)).toEqual([{ amount: AMOUNT, state: "sent" }]);
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
    expect(privy.signTransaction).not.toHaveBeenCalled();
    expect(sent().programs.filter((p) => p !== "ComputeBudget111111111111111111111111111111")).toEqual([ASSOCIATED_TOKEN_PROGRAM, JUPITER_SWAP_PROGRAM]);
    expect(execution.positions(HANDLE).map((p) => [p.venue, p.market, p.side, p.size, p.spentMicros, p.state])).toEqual([
      ["jupiter_spot", WIF, "buy", tokensFor(AMOUNT, WIF_PRICE, 6), AMOUNT, "open"],
    ]);
  });

  it("signs nothing when Jupiter's quote buys too little at the card's price", async () => {
    spotFill.slipBps = 300n;
    const basketCall = call();
    const outcome = await executor().callBasket(basketCall);
    expect(outcome.kind).not.toBe("done");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
    expect(execution.positions(HANDLE)).toEqual([]);
    expect(reserved(basketCall.confirmationId).every((r) => r.state === "rejected")).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith("spot buy refused before signing", expect.objectContaining({ reason: "quote" }));
  });

  it("signs nothing without the spot venue wired, or once the token has no fresh price", async () => {
    expect((await executor({ spotSwap: undefined }).callBasket(call())).kind).not.toBe("done");
    const unpriced: Quotes = { ...spotQuotes, forTime: () => ({ ...spotCatalog, spots: spotCatalog.spots!.map((s) => ({ ...s, priceMicros: null })) }) };
    expect((await executor({ quotes: unpriced }).callBasket(call())).kind).not.toBe("done");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ["sends the tokens to someone else's account", tampered((b) => ({
      ...b, swapInstruction: { ...b.swapInstruction, accounts: b.swapInstruction.accounts.map((a, i) => (i === 2 ? { ...a, pubkey: ATTACKER } : a)) },
    }))],
    ["spends more than the reservation inside route_v2", tampered((b) => {
      const data = Buffer.from(b.swapInstruction.data, "base64");
      data.writeBigUInt64LE(AMOUNT + 1n, 8);
      return { ...b, swapInstruction: { ...b.swapInstruction, data: data.toString("base64") } };
    })],
    ["creates an account for another mint", tampered((b) => ({
      ...b, setupInstructions: [{ ...b.setupInstructions[0]!, accounts: b.setupInstructions[0]!.accounts.map((a, i) => (i === 3 ? { ...a, pubkey: SOL } : a)) }],
    }))],
  ])("never reaches Privy with a build that %s: the guard refuses it", async (_name, spotSwap) => {
    const basketCall = call();
    const outcome = await executor({ spotSwap }).callBasket(basketCall);
    expect(outcome.kind).not.toBe("done");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
    expect(execution.positions(HANDLE)).toEqual([]);
  });
});

describe("a live spot fold", () => {
  const SIZE = 16_200_000n;
  let opens = 0;
  let balances: Map<string, bigint | null>;

  async function heldSpot(offerId = "offer-1") {
    const open = wallets.recordConfirmation({ handle: HANDLE, kind: "basket", ref: offerId, amountMicros: AMOUNT, eventId: `open-${offerId}`, at: clock });
    execution.claimRun(open.id, "test", clock);
    const leg: SpotLeg = { ...spotCard.legs[0] as SpotLeg, usdcMicros: AMOUNT };
    execution.savePlan(open.id, { legs: [leg] }, clock);
    const reservationId = 80_000 + ++opens;
    execution.addStep({
      reservationId, confirmationId: open.id, kind: "jupiter_spot_buy", legIndex: 0, at: clock,
      detail: { position: { handle: HANDLE, venue: "jupiter_spot", market: WIF, side: "buy", childIndex: null, size: String(SIZE), spentMicros: String(AMOUNT) } },
    });
    execution.updateStep(reservationId, { signature: `open-sig-${offerId}`, landing: "landed" }, clock);
    execution.openPosition(reservationId, `open-sig-${offerId}`, "open", clock);
    const closing = wallets.recordConfirmation({ handle: HANDLE, kind: "basket", ref: closeRef(open.id), amountMicros: AMOUNT, eventId: `close-${offerId}`, at: clock });
    const close: BasketClose = { groupId: "g", offerId, confirmationId: closing.id, openConfirmationId: open.id, handle: HANDLE };
    return close;
  }

  function closeDeps(override: Partial<CloseDeps> = {}): CloseDeps {
    return {
      db, wallets, execution, chain: chain.chain, phoenix: fakePhoenix(), jupiter: fakeJupiter(TAKER, () => ({}) as never).jupiter, signer: signer(),
      perps: () => [], spotSwap: fakeSpotSwap, spots: () => spotCatalog.spots!, lockWallet: async () => () => {},
      now: () => clock, sleep: async (ms) => { clock += ms; }, logger, ...override,
    };
  }

  beforeEach(async () => {
    privy.signAndSendTransaction.mockImplementation(async () => ({ hash: "close-sig" }));
    const wifAccount = await associatedTokenAccount(TAKER, WIF);
    balances = new Map([[wifAccount, SIZE]]);
    vi.mocked(chain.chain.tokenBalance).mockImplementation(async (account: string) => balances.get(account) ?? 0n);
  });

  const proceeds = (tokens: bigint) => tokens * WIF_PRICE / 1_000_000n;

  it("sells what the call bought back to USDC on a zero reservation, valued at the swap quote", async () => {
    const close = await heldSpot();
    const outcome = await closeLiveBasket(closeDeps(), close);
    expect(fakeSpotSwap).toHaveBeenCalledWith({ inputMint: WIF, outputMint: USDC_MINT, amount: SIZE, taker: TAKER });
    expect(outcome).toMatchObject({
      kind: "done", spentMicros: AMOUNT, proceedsMicros: proceeds(SIZE), realizedPnlMicros: proceeds(SIZE) - AMOUNT,
      lines: ["est. at the swap quote. the fill can differ."],
    });
    expect(sent().programs.filter((p) => p !== "ComputeBudget111111111111111111111111111111")).toEqual([ASSOCIATED_TOKEN_PROGRAM, JUPITER_SWAP_PROGRAM]);
    expect(reserved(close.confirmationId)).toEqual([{ amount: 0n, state: "sent" }]);
    expect(execution.closeAttempts(close.confirmationId).map((a) => [a.landing, a.signature, a.detail.step])).toEqual([["landed", "close-sig", "jupiter_spot_sell"]]);
    expect(execution.openPositionsFor(HANDLE)).toEqual([]);
  });

  it("sells only this call's tokens when the account holds more, and only what's left when it holds less", async () => {
    const wifAccount = await associatedTokenAccount(TAKER, WIF);
    balances.set(wifAccount, SIZE * 3n);
    await closeLiveBasket(closeDeps(), await heldSpot("offer-1"));
    expect(fakeSpotSwap).toHaveBeenLastCalledWith(expect.objectContaining({ amount: SIZE }));
    balances.set(wifAccount, SIZE / 2n);
    await closeLiveBasket(closeDeps(), await heldSpot("offer-2"));
    expect(fakeSpotSwap).toHaveBeenLastCalledWith(expect.objectContaining({ amount: SIZE / 2n }));
  });

  it("signs nothing when the account holds none of the token", async () => {
    balances.clear();
    const close = await heldSpot();
    const outcome = await closeLiveBasket(closeDeps(), close);
    expect(outcome.kind).not.toBe("done");
    expect(fakeSpotSwap).not.toHaveBeenCalled();
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });

  it("signs nothing when the quote pays too little for the price, the close's own price first", async () => {
    const close = await heldSpot();
    spotFill.slipBps = 300n;
    expect((await closeLiveBasket(closeDeps(), close)).kind).not.toBe("done");
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("spot sale refused before signing", expect.objectContaining({ reason: "quote" }));
    // Priced lower at the close itself, the same quote holds.
    spotFill.slipBps = 0n;
    spotFill.prices.set(WIF, WIF_PRICE * 97n / 100n);
    const repriced = { ...close, spotPrices: new Map([[WIF, WIF_PRICE * 97n / 100n]]) };
    expect((await closeLiveBasket(closeDeps({ spots: () => spotCatalog.spots! }), repriced)).kind).toBe("done");
  });

  it("leaves a sale whose landing nobody proves unsure, never signed twice", async () => {
    chain.state.defaultStatus = NONE;
    const close = await heldSpot();
    const outcome = await closeLiveBasket(closeDeps(), close);
    expect(outcome.kind).toBe("ambiguous");
    expect(execution.closeAttempts(close.confirmationId).map((a) => [a.landing, a.signature])).toEqual([["unknown", "close-sig"]]);
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(1);
  });
});

describe("a database made before spot", () => {
  /** Puts back a table's pre-spot CHECKs, as an older Bluff created it. */
  function downgrade(table: string) {
    const sql = String(db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)!.sql);
    const old = sql
      .replace(", 'jupiter_spot_buy'", "").replace(", 'jupiter_spot'", "").replace(", 'buy'", "")
      .replace(new RegExp(`^CREATE TABLE "?${table}"?`), `CREATE TABLE ${table}_old`);
    db.exec(old);
    db.exec(`INSERT INTO ${table}_old SELECT * FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_old RENAME TO ${table};`);
  }

  it("has its tables rebuilt to allow spot, every row kept, ids carrying on", () => {
    execution.addStep({
      reservationId: 7, confirmationId: 1, kind: "phoenix_open", legIndex: 0, at: clock,
      detail: { position: { handle: HANDLE, venue: "phoenix", market: "NVDA", side: "long", childIndex: 1, size: "5", spentMicros: "1000000" } },
    });
    execution.updateStep(7, { signature: "perp-sig", landing: "landed" }, clock);
    execution.openPosition(7, "perp-sig", "open", clock);
    for (const table of ["execution_steps", "execution_positions", "execution_close_attempts"]) downgrade(table);
    expect(() => db.prepare("INSERT INTO execution_positions (confirmation_id, handle, venue, market, side, child_index, size, spent_micros, signature, state, opened_at) VALUES (1, 'h', 'jupiter_spot', 'm', 'buy', NULL, '1', 1, 's', 'open', 1)").run())
      .toThrow(/CHECK/);

    const migrated = new ExecutionStorage(db);
    expect(migrated.steps(1).map((s) => [s.kind, s.signature])).toEqual([["phoenix_open", "perp-sig"]]);
    const [perp] = migrated.positions(HANDLE);
    expect(perp).toMatchObject({ venue: "phoenix", market: "NVDA", size: 5n });
    migrated.addStep({
      reservationId: 8, confirmationId: 2, kind: "jupiter_spot_buy", legIndex: 0, at: clock,
      detail: { position: { handle: HANDLE, venue: "jupiter_spot", market: WIF, side: "buy", childIndex: null, size: "9", spentMicros: "1000000" } },
    });
    migrated.updateStep(8, { signature: "spot-sig", landing: "landed" }, clock);
    migrated.openPosition(8, "spot-sig", "open", clock);
    const spot = migrated.positions(HANDLE).find((p) => p.venue === "jupiter_spot")!;
    expect(spot).toMatchObject({ market: WIF, side: "buy", size: 9n });
    expect(spot.id).toBeGreaterThan(perp!.id);
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'execution_steps_confirmation'").all();
    expect(indexes).toHaveLength(1);
    // Opened again, nothing more is rebuilt.
    const before = String(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'execution_positions'").get()!.sql);
    new ExecutionStorage(db);
    expect(String(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'execution_positions'").get()!.sql)).toBe(before);
  });
});
