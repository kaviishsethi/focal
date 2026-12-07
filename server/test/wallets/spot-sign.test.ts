// The guard for spot swaps (sign.ts jupiter_spot_buy and jupiter_spot_sell): exactly one route_v2
// between the member's USDC account and the member's own account for an allowlisted mint, within the
// reservation, through the real signer with Privy stood in for.
import { DatabaseSync } from "node:sqlite";
import type { Instruction } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SPOT_TOKENS } from "../../src/venues/spot.ts";
import { createSigner, SignError, type SignErrorCode, type SignStep } from "../../src/wallets/sign.ts";
import { WalletStorage } from "../../src/wallets/storage.ts";
import { PHUSD_MINT, USDC_MINT, WSOL_MINT } from "../../src/wallets/policy.ts";
import { DESTINATION, fakePrivy, HANDLE, ix, MEMBER, OTHER_MINT, OWN, STRANGER, tx, WALLET_ID } from "./helpers.ts";

const at = Date.now();
const JITOSOL = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

let db: DatabaseSync;
let storage: WalletStorage;
let privy: ReturnType<typeof fakePrivy>;
let logger: { warn: ReturnType<typeof vi.fn<(...args: unknown[]) => void>> };

/** A basket confirmation of `confirmed`, with `amount` of it reserved (0 for a close's step). */
function reserve(confirmed: bigint, amount = confirmed): number {
  const { id } = storage.recordConfirmation({
    handle: HANDLE, kind: "basket", recipientAddress: null, ref: `basket-${Math.random()}`, amountMicros: confirmed, eventId: `e${Math.random()}`, at,
  });
  const result = storage.reserve(id, amount, at);
  if (!result.ok) throw new Error(result.reason);
  return result.reservation.id;
}

const signer = () => createSigner({ storage, privy: privy.sdk, authorizationKey: "test-key", logger, now: () => at + 7 });
const buy = (mint = JITOSOL): { sponsor: boolean; step: SignStep } => ({ sponsor: true, step: { kind: "jupiter_spot_buy", mint } });
const sell = (mint = JITOSOL): { sponsor: boolean; step: SignStep } => ({ sponsor: true, step: { kind: "jupiter_spot_sell", mint } });
const lastReason = () => (logger.warn.mock.lastCall?.[1] as { reason?: string } | undefined)?.reason;

async function code(work: Promise<unknown>): Promise<SignErrorCode> {
  const error = await work.then(() => undefined, (e: unknown) => e);
  if (!(error instanceof SignError)) throw new Error(`expected a SignError, got ${String(error)}`);
  return error.code;
}

/** What buildSpotBuy compiles: the member's account for the mint, created idempotently, then USDC into it. */
const buyInstructions = (amount: bigint, mint = JITOSOL): Instruction[] => [
  ix.computeBudget(),
  ix.createTokenAccount({ mint, account: OWN.spots[mint]!, owner: MEMBER }),
  ix.routeV2(amount, OWN.spots[mint]!, { destinationMint: mint }),
];
/** What buildSpotSell compiles: the member's USDC account, created idempotently, then the token into it. */
const sellInstructions = (tokens: bigint, mint = JITOSOL): Instruction[] => [
  ix.computeBudget(),
  ix.createTokenAccount({ mint: USDC_MINT, account: OWN.usdc, owner: MEMBER }),
  ix.routeV2(tokens, OWN.usdc, { source: OWN.spots[mint]!, sourceMint: mint, destinationMint: USDC_MINT }),
];

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  storage = new WalletStorage(db);
  storage.saveMember({ handle: HANDLE, privyUserId: "did:privy:member", walletId: WALLET_ID, address: MEMBER }, at);
  storage.setSigner(HANDLE, "active", at);
  privy = fakePrivy();
  logger = { warn: vi.fn<(...args: unknown[]) => void>() };
});
afterEach(() => db.close());

describe("member accounts", () => {
  it("derive the member's own account for every allowlisted spot mint", () => {
    expect(Object.keys(OWN.spots).sort()).toEqual(SPOT_TOKENS.map(({ mint }) => mint).sort());
    expect(OWN.spots[WSOL_MINT]).toBe(OWN.wsol);
    expect(OWN.spots[USDC_MINT]).toBeUndefined();
  });
});

describe("jupiter_spot_buy", () => {
  it("signs USDC into the member's own account for each allowlisted mint, up to the reservation", async () => {
    for (const { mint } of SPOT_TOKENS) {
      const id = reserve(5_000_000n);
      await expect(signer().signAndSend(id, tx(buyInstructions(5_000_000n, mint)), buy(mint))).resolves.toMatchObject({ state: "sent" });
    }
    expect(privy.signAndSendTransaction).toHaveBeenCalledTimes(SPOT_TOKENS.length);
  });

  it("signs a swap spending less than the reservation, and one with no account to create", async () => {
    const id = reserve(5_000_000n);
    await expect(signer().signAndSend(id, tx(buyInstructions(4_990_000n).slice(0, 1).concat(buyInstructions(4_990_000n).slice(2))), buy()))
      .resolves.toMatchObject({ state: "sent" });
  });

  it("lets wrapped SOL's own account close back to the member, and no other mint's", async () => {
    const sol = reserve(5_000_000n);
    await expect(signer().signAndSend(sol, tx([...buyInstructions(5_000_000n, WSOL_MINT), ix.closeAccount(OWN.wsol)]), buy(WSOL_MINT)))
      .resolves.toMatchObject({ state: "sent" });
    const jito = reserve(5_000_000n);
    expect(await code(signer().signAndSend(jito, tx([...buyInstructions(5_000_000n), ix.closeAccount(OWN.spots[JITOSOL]!)]), buy()))).toBe("policy_denied");
    expect(lastReason()).toBe("token_instruction");
  });

  it.each([
    ["more USDC than the reservation", () => buyInstructions(5_000_001n), JITOSOL, "over_amount"],
    ["a mint off the allowlist", () => buyInstructions(1_000_000n).slice(0, 1).concat(ix.routeV2(1_000_000n, DESTINATION, { destinationMint: OTHER_MINT })), OTHER_MINT, "mint_not_allowed"],
    ["USDC itself as the spot mint", () => [ix.routeV2(1_000_000n, OWN.usdc, { destinationMint: USDC_MINT })], USDC_MINT, "mint_not_allowed"],
    ["a swap into another allowlisted mint than the step's", () => buyInstructions(1_000_000n, BONK), JITOSOL, "mint_not_allowed"],
    ["a swap from another mint", () => [ix.routeV2(1_000_000n, OWN.spots[JITOSOL]!, { sourceMint: PHUSD_MINT, destinationMint: JITOSOL })], JITOSOL, "swap_mints"],
    ["a swap into someone else's account", () => [ix.routeV2(1_000_000n, DESTINATION, { destinationMint: JITOSOL })], JITOSOL, "swap_destination"],
    ["a swap from someone else's USDC", () => [ix.routeV2(1_000_000n, OWN.spots[JITOSOL]!, { destinationMint: JITOSOL, source: DESTINATION })], JITOSOL, "swap_source"],
    ["a swap by someone else", () => [ix.routeV2(1_000_000n, OWN.spots[JITOSOL]!, { destinationMint: JITOSOL, owner: STRANGER })], JITOSOL, "swap_owner"],
    ["a token account for someone else", () => [ix.createTokenAccount({ mint: JITOSOL, account: DESTINATION, owner: STRANGER }), ...buyInstructions(1_000_000n).slice(2)], JITOSOL, "token_account"],
    ["a token account for USDC", () => [ix.createTokenAccount({ mint: USDC_MINT, account: OWN.usdc, owner: MEMBER }), ...buyInstructions(1_000_000n).slice(2)], JITOSOL, "mint_not_allowed"],
    ["two swaps", () => [...buyInstructions(500_000n), ix.routeV2(500_000n, OWN.spots[JITOSOL]!, { destinationMint: JITOSOL })], JITOSOL, "step_instructions"],
    ["no swap at all", () => buyInstructions(1_000_000n).slice(0, 2), JITOSOL, "step_instructions"],
    ["a USDC transfer alongside", () => [...buyInstructions(1_000_000n), ix.transferChecked(1n)], JITOSOL, "token_instruction"],
    ["a SOL transfer alongside", () => [...buyInstructions(1_000_000n), ix.system()], JITOSOL, "program_not_allowed"],
    ["a Jupiter prediction order alongside", () => [...buyInstructions(1_000_000n), ix.createOrder2(1_000_000n)], JITOSOL, "instruction_for_step"],
  ] as const)("refuses %s", async (_name, build, mint, reason) => {
    const id = reserve(5_000_000n);
    expect(await code(signer().signAndSend(id, tx([...build()]), buy(mint)))).toBe("policy_denied");
    expect(lastReason()).toBe(reason);
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
    // A refusal gives the amount back: nothing moved.
    expect(storage.reservation(id)?.state).toBe("rejected");
  });

  it("refuses a swap whose mints come from a lookup table", async () => {
    const id = reserve(5_000_000n);
    // The test lookup table holds USDC's mint, so the swap's source mint isn't in the message.
    expect(await code(signer().signAndSend(id, tx(buyInstructions(1_000_000n).slice(2), { lookupTable: true }), buy()))).toBe("policy_denied");
    expect(lastReason()).toBe("lookup_table_mint");
  });

  it("refuses a buy on a zero reservation", async () => {
    const id = reserve(5_000_000n, 0n);
    expect(await code(signer().signAndSend(id, tx(buyInstructions(0n)), buy()))).toBe("policy_denied");
    expect(lastReason()).toBe("zero_reservation_step");
  });

  it("refuses the gas step's swap and a spot buy named as gas", async () => {
    const id = reserve(5_000_000n);
    expect(await code(signer().signAndSend(id, tx(buyInstructions(1_000_000n)), { sponsor: true, step: { kind: "gas" } }))).toBe("policy_denied");
    expect(lastReason()).toBe("mint_not_allowed");
  });
});

describe("jupiter_spot_sell", () => {
  it("signs the member's own tokens back into the member's USDC account on a zero reservation, for each mint", async () => {
    for (const { mint } of SPOT_TOKENS) {
      const id = reserve(5_000_000n, 0n);
      // A sale's input is the token, never USDC: any amount of it is the member's own.
      await expect(signer().signAndSend(id, tx(sellInstructions(123_456_789_000n, mint)), sell(mint))).resolves.toMatchObject({ state: "sent" });
    }
  });

  it.each([
    ["a reserved amount", 1n, () => sellInstructions(1_000n), JITOSOL, "zero_reservation_step"],
    ["a mint off the allowlist", 0n, () => [ix.routeV2(1_000n, OWN.usdc, { source: DESTINATION, sourceMint: OTHER_MINT, destinationMint: USDC_MINT })], OTHER_MINT, "mint_not_allowed"],
    ["a sale into someone else's USDC", 0n, () => [ix.routeV2(1_000n, DESTINATION, { source: OWN.spots[JITOSOL]!, sourceMint: JITOSOL, destinationMint: USDC_MINT })], JITOSOL, "swap_destination"],
    ["a sale into another mint", 0n, () => [ix.routeV2(1_000n, OWN.spots[BONK]!, { source: OWN.spots[JITOSOL]!, sourceMint: JITOSOL, destinationMint: BONK })], JITOSOL, "swap_mints"],
    ["a sale of another mint than the step's", 0n, () => sellInstructions(1_000n, BONK), JITOSOL, "swap_mints"],
    ["a sale from someone else's account", 0n, () => [ix.routeV2(1_000n, OWN.usdc, { source: DESTINATION, sourceMint: JITOSOL, destinationMint: USDC_MINT })], JITOSOL, "swap_source"],
    ["USDC spent on a sale", 0n, () => buyInstructions(1_000_000n).slice(2), JITOSOL, "swap_mints"],
    ["creating the token's account", 0n, () => [ix.createTokenAccount({ mint: JITOSOL, account: OWN.spots[JITOSOL]!, owner: MEMBER }), ...sellInstructions(1_000n).slice(2)], JITOSOL, "mint_not_allowed"],
    ["closing wrapped SOL after", 0n, () => [...sellInstructions(1_000n, WSOL_MINT), ix.closeAccount(OWN.wsol)], WSOL_MINT, "token_instruction"],
    ["a USDC transfer alongside", 0n, () => [...sellInstructions(1_000n), ix.transferChecked(1n)], JITOSOL, "token_instruction"],
  ] as const)("refuses %s", async (_name, amount, build, mint, reason) => {
    const id = reserve(5_000_000n, amount);
    expect(await code(signer().signAndSend(id, tx([...build()]), sell(mint)))).toBe("policy_denied");
    expect(lastReason()).toBe(reason);
    expect(privy.signAndSendTransaction).not.toHaveBeenCalled();
  });
});
