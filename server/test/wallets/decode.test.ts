// The guard's venue decoders against recorded mainnet transactions (test/fixtures/execution) and
// minimal rebuilds of the same layouts. Nothing here reaches an RPC.
import { readFileSync } from "node:fs";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getBase64Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
} from "@solana/kit";
import { beforeAll, describe, expect, it } from "vitest";
import { createOrder2, emberDepositAmount, routeV2InAmount } from "../../src/wallets/decode.ts";
import { USDC_MINT, WSOL_MINT } from "../../src/wallets/policy.ts";
import { associatedTokenAccount, refusal, type Allowance } from "../../src/wallets/sign.ts";

const fixtures = new URL("../fixtures/execution/", import.meta.url);
const recorded = JSON.parse(readFileSync(new URL("recorded-transactions.json", fixtures), "utf8")) as
  Record<string, { owner: string; transaction: string }>;
const swap = JSON.parse(readFileSync(new URL("swap-v2-build.json", fixtures), "utf8"));

const ORDERS = {
  Q46gxg8ibhFfhHsHEpPwSoiSh8499uyYKRo4s6cxpeSvs54qTq6i8aHQCr3bwpWTrWoiZP47zHd6EBa9dSgovL5: 93_000_000n,
  "5MEKBFa8gxU4DZomk2KcRzeribNJMx9LW2kvX13TYdHHZ4bjKWiWQMcsvfiu1s7sJXsxdvQZeqRWugxHsgGykzHK": 50_000_000n,
  nW4oEAAb4W8VUSPbcRKAW6KH7FwTZrqasYXb7TkFQEarGiJJWJsW9vNeXCky4phks7Ga1ckRVGYRonVf9TGjM3B: 35_821_039n,
};
const EMBER_SAMPLE = "59e2WkcfMLZytm9MkPcyGyjXyjTKBDCV43JHEgpJjFxpLX7z1rKm2iL1q81i6A7DMR8sBXKeExn2mhQQqtByX8pz";
const JUPUSD = "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD";

const bytes = (base64: string) => Uint8Array.from(getBase64Encoder().encode(base64));

function message(base64: string) {
  const { messageBytes } = getTransactionDecoder().decode(bytes(base64));
  return getCompiledTransactionMessageDecoder().decode(messageBytes);
}

/** The recorded transaction with one static account swapped for another. */
function withStatic(base64: string, from: string, to: string): Uint8Array {
  const transaction = getTransactionDecoder().decode(bytes(base64));
  const decoded = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
  const staticAccounts = decoded.staticAccounts.map((a) => (a === from ? address(to) : a));
  const messageBytes = getCompiledTransactionMessageEncoder().encode({ ...decoded, staticAccounts } as typeof decoded);
  return Uint8Array.from(getTransactionEncoder().encode({ ...transaction, messageBytes: messageBytes as typeof transaction.messageBytes }));
}

const venueData = (base64: string, program: string) => {
  const m = message(base64);
  if (m.version === 1) throw new Error("recorded transactions are v0");
  return m.instructions.filter((i) => m.staticAccounts[i.programAddressIndex] === program).map((i) => i.data!);
};

describe("CreateOrder2", () => {
  it.each(Object.entries(ORDERS))("reads %s's deposit as the recorded token delta", (signature, deposit) => {
    const [data] = venueData(recorded[signature]!.transaction, "3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp");
    expect(createOrder2(data!)).toMatchObject({ isYes: true, isBuy: true, depositMicros: deposit });
  });

  it("finds the deposit after strings of any length, and rejects anything cut short", () => {
    const [data] = venueData(recorded[Object.keys(ORDERS)[0]!]!.transaction, "3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp");
    const original = Uint8Array.from(data!);
    // Shorten the first string from 32 to 31 bytes: the deposit moves one byte left.
    const shorter = Uint8Array.from([...original.subarray(0, 8), 31, 0, 0, 0, ...original.subarray(12, 43), ...original.subarray(44)]);
    expect(createOrder2(shorter)?.depositMicros).toBe(93_000_000n);
    expect(createOrder2(original.subarray(0, 100))).toBeNull();
    expect(createOrder2(Uint8Array.from([...original.subarray(0, 8), 255, 255, 255, 255]))).toBeNull();
  });

  describe("in the guard", () => {
    const [signature, deposit] = Object.entries(ORDERS)[0]!;
    const { owner, transaction } = recorded[signature]!;
    let allowance: Allowance;
    beforeAll(async () => {
      allowance = { kind: "basket", amountMicros: deposit, member: owner, wsolAccount: await associatedTokenAccount(owner, WSOL_MINT) };
    });

    it("refuses the recorded order, which deposits JupUSD", () => {
      expect(refusal(bytes(transaction), allowance)).toBe("not_usdc");
    });

    it("allows the same order in USDC up to the reservation, and not a micro-dollar past it", () => {
      const usdc = withStatic(transaction, JUPUSD, USDC_MINT);
      expect(refusal(usdc, allowance)).toBeNull();
      expect(refusal(usdc, { ...allowance, amountMicros: deposit - 1n })).toBe("over_amount");
    });

    it("refuses it for another member", () => {
      const usdc = withStatic(transaction, JUPUSD, USDC_MINT);
      expect(refusal(usdc, { ...allowance, member: "BG1Ch1rkDv6473VC31HRJFg7zzfAGvsMGvMnHnAXJK1b" })).toBe("jupiter_owner");
    });
  });
});

describe("Ember deposit", () => {
  const { owner, transaction } = recorded[EMBER_SAMPLE]!;

  it("reads the recorded deposit", () => {
    const [data] = venueData(transaction, "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy");
    expect(emberDepositAmount(data!)).toBe(160_000n);
    expect(emberDepositAmount(Uint8Array.from([...data!, 0]))).toBeNull();
    expect(emberDepositAmount(new Uint8Array(16))).toBeNull();
  });

  it("refuses the recorded deposit in the guard: Phoenix's app loads the mints from a lookup table", async () => {
    const wsolAccount = await associatedTokenAccount(owner, WSOL_MINT);
    expect(refusal(bytes(transaction), { kind: "basket", amountMicros: 10_000_000n, member: owner, wsolAccount })).toBe("lookup_table_mint");
  });
});

describe("route_v2", () => {
  const taker = address(swap.swapInstruction.accounts[0].pubkey as string);
  const toInstruction = (ix: { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }): Instruction => ({
    programAddress: address(ix.programId),
    accounts: ix.accounts.map((a) => ({
      address: address(a.pubkey),
      role: a.isSigner ? (a.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : a.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
    })),
    data: bytes(ix.data),
  });

  /** The recorded build compiled as Bluff compiles it: the taker pays, the mints stay out of the lookup table. */
  function compiled(keepStatic: readonly string[]): Uint8Array {
    const [table, addresses] = Object.entries(swap.addressesByLookupTableAddress as Record<string, string[]>)[0]!;
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(taker, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash("EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k"), lastValidBlockHeight: 1n }, m),
      (m) => appendTransactionMessageInstructions([
        ...swap.computeBudgetInstructions, ...swap.setupInstructions, swap.swapInstruction, swap.cleanupInstruction,
      ].map(toInstruction), m),
    );
    const compressed = compressTransactionMessageUsingAddressLookupTables(message, {
      [address(table)]: addresses.filter((a) => !keepStatic.includes(a)) as Address[],
    });
    return Uint8Array.from(getTransactionEncoder().encode(compileTransaction(compressed)));
  }

  it("reads the recorded in_amount", () => {
    expect(routeV2InAmount(bytes(swap.swapInstruction.data))).toBe(500_000n);
    expect(routeV2InAmount(bytes(swap.swapInstruction.data).subarray(0, 16))).toBeNull();
  });

  it("allows the recorded swap to the taker's own wSOL account, within the reservation", async () => {
    const wsolAccount = await associatedTokenAccount(taker, WSOL_MINT);
    expect(wsolAccount).toBe(swap.cleanupInstruction.accounts[0].pubkey);
    const transaction = compiled([USDC_MINT, WSOL_MINT]);
    const allowance: Allowance = { kind: "basket", amountMicros: 500_000n, member: taker, wsolAccount };
    expect(refusal(transaction, allowance)).toBeNull();
    expect(refusal(transaction, { ...allowance, amountMicros: 499_999n })).toBe("over_amount");
    expect(refusal(transaction, { ...allowance, kind: "share", usdcDestination: wsolAccount })).not.toBeNull();
  });

  it("refuses it when the mints come from Jupiter's lookup table", async () => {
    const wsolAccount = await associatedTokenAccount(taker, WSOL_MINT);
    expect(refusal(compiled([]), { kind: "basket", amountMicros: 500_000n, member: taker, wsolAccount })).toBe("lookup_table_mint");
  });
});

it("round-trips a recorded transaction through the rebuild helper unchanged", () => {
  const [signature] = Object.keys(ORDERS);
  const { transaction } = recorded[signature!]!;
  expect(getBase64Decoder().decode(withStatic(transaction, "none", "none"))).toBe(transaction);
});
