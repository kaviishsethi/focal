// The compiler keeps every lookup-table index pointing at the address it stood for: each compiled
// message, resolved against the table as given, has exactly the source instructions' accounts.
// The recorded gas swap (its own table has duplicates and holds USDC and wSOL, which stay static)
// and a Phoenix open against Phoenix's recorded table (USDC and PhUsd in it, also kept static).
import { readFileSync } from "node:fs";
import {
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Instruction,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import type { PerpLeg } from "../../src/basket/index.ts";
import { compile, computeBudget, toInstruction } from "../../src/execution/chain.ts";
import type { SwapBuild } from "../../src/execution/gas.ts";
import { openInstructions, closeInstructions } from "../../src/execution/phoenix.ts";
import { PHUSD_MINT, USDC_MINT, WSOL_MINT } from "../../src/wallets/policy.ts";
import { associatedTokenAccount } from "../../src/wallets/sign.ts";
import { KEYS, MARKET, paired, TAKER } from "./fakes.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/execution/${name}`, import.meta.url), "utf8"));
const swap = fixture("swap-v2-build.json") as SwapBuild;
const phoenixTable = fixture("phoenix-lookup-table.json") as { table: string; entries: string[] };
const BLOCKHASH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";

/** Each compiled instruction's program and accounts, every lookup resolved against `tables`. */
function resolve(transaction: string, tables: Record<string, readonly string[]>) {
  const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(transaction));
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  if (message.version !== 0) throw new Error("expected v0");
  const lookups = message.addressTableLookups ?? [];
  const writable = lookups.flatMap((l) => l.writableIndexes.map((i) => tables[l.lookupTableAddress]![i]!));
  const readonly = lookups.flatMap((l) => l.readonlyIndexes.map((i) => tables[l.lookupTableAddress]![i]!));
  const keys = [...message.staticAccounts, ...writable, ...readonly];
  return {
    lookedUp: writable.length + readonly.length,
    staticAccounts: message.staticAccounts as readonly string[],
    instructions: message.instructions.map((ix) => ({ program: keys[ix.programAddressIndex], accounts: (ix.accountIndices ?? []).map((i) => keys[i]) })),
  };
}

const source = (instructions: readonly Instruction[]) =>
  instructions.map((ix) => ({ program: ix.programAddress, accounts: (ix.accounts ?? []).map((a) => a.address) }));

describe("compile with lookup tables", () => {
  it("resolves the recorded gas swap's every route account to the address it stood for", async () => {
    const tables = swap.addressesByLookupTableAddress!;
    const instructions = [...computeBudget(400_000, 10_000n),
      ...[...swap.setupInstructions, swap.swapInstruction, swap.cleanupInstruction!].map(toInstruction)];
    const keepStatic = [USDC_MINT, WSOL_MINT, await associatedTokenAccount(TAKER, WSOL_MINT), await associatedTokenAccount(TAKER, USDC_MINT)];
    const compiled = resolve(compile({ feePayer: TAKER, instructions, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, lookupTables: tables, keepStatic }), tables);
    // Position by position, every instruction: 31 route accounts in the swap among them.
    expect(compiled.instructions).toEqual(source(instructions));
    expect(swap.swapInstruction.accounts).toHaveLength(31);
    expect(compiled.lookedUp).toBeGreaterThan(0);
    for (const kept of keepStatic) expect(compiled.staticAccounts).toContain(kept);
  });

  it("resolves a Phoenix open and close against Phoenix's recorded table", async () => {
    const tables = { [phoenixTable.table]: phoenixTable.entries };
    const leg = paired.legs.find((l): l is PerpLeg => l.kind === "perp")!;
    for (const body of [
      await openInstructions({ member: TAKER, keys: KEYS, market: MARKET, leg, child: { index: 3, register: true, merge: false } }),
      await closeInstructions({ member: TAKER, keys: KEYS, market: MARKET, childIndex: 3, positionLots: 5n, priceLimit: leg.priceLimit }),
    ]) {
      const instructions = [...computeBudget(600_000, 50_000n), ...body];
      const compiled = resolve(compile({
        feePayer: TAKER, instructions, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, lookupTables: tables, keepStatic: [USDC_MINT, PHUSD_MINT],
      }), tables);
      expect(compiled.instructions).toEqual(source(instructions));
      expect(compiled.lookedUp).toBeGreaterThan(0);
    }
    // USDC (index 7) and PhUsd (index 13) sit early in the table, so dropping them would shift the rest.
    expect(phoenixTable.entries.indexOf(USDC_MINT)).toBe(7);
    expect(phoenixTable.entries.indexOf(PHUSD_MINT)).toBe(13);
  });
});
