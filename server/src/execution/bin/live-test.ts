// `npm run live:test -w server -- T1` (T0 to T8): the execution design's live tests (§8), one at a
// time, each the smallest that settles one unknown. Every test but T0 prints what it costs and signs
// nothing until you type "yes". T0 is build-only: it changes nothing and needs no keys.
//
// T1–T8 use the test member set up through the setup page (BLUFF_TEST_HANDLE, signer active), and
// T1 and T8 a second one (BLUFF_TEST_HANDLE_2). They need Privy's app ID and secret, Bluff's signer
// from `npm run privy:init`, and SOLANA_RPC_URL. Run T2 right after privy:init.
// Nothing here prints a key, a secret or a transaction body.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline/promises";
import { AccountRole, address, getTransactionDecoder, type Instruction } from "@solana/kit";
import { config as basketConfig } from "../../basket/index.ts";
import type { EventLeg, PerpLeg } from "../../basket/index.ts";
import { botConfig } from "../../bot/config.ts";
import { newReference } from "../../split/pay.ts";
import { JupiterClient } from "../../venues/jupiter.ts";
import { ASSOCIATED_TOKEN_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from "../../wallets/policy.ts";
import { createPrivy, findSent, loadAuthorizationKey, loadSignerIds } from "../../wallets/privy.ts";
import { associatedTokenAccount, createSigner, SignError } from "../../wallets/sign.ts";
import { WalletStorage } from "../../wallets/storage.ts";
import type { MemberWallet } from "../../wallets/storage.ts";
import { awaitLanding, compile, computeBudget, createChain, toInstruction } from "../chain.ts";
import { executionConfig } from "../config.ts";
import { buildGasSwap, jupiterSwapApi, unitsFor } from "../gas.ts";
import { createOrder, execute, JUPITER_COSIGNER, memberSignature, orderStatus, withMemberSignature } from "../jupiter.ts";
import { chooseExecutor } from "../live.ts";
import { checkRegister, childFacts, closeInstructions, openInstructions, phoenixApi, traderAccounts } from "../phoenix.ts";
import type { PhoenixMarket } from "../phoenix.ts";
import { chooseChild } from "../plan.ts";
import { buildShare } from "../share.ts";

const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";
const env = process.env;
const test = (process.argv[2] ?? "").toUpperCase();
const args = process.argv.slice(3);

/** Shows the cost and waits for a typed "yes". Anything else stops the test before it signs. */
async function confirmCost(cost: string): Promise<void> {
  console.log(`${test} costs ${cost}.`);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('Type "yes" to sign it: ');
  prompt.close();
  if (answer.trim() !== "yes") {
    console.log("Stopped. Nothing was signed.");
    process.exit(0);
  }
}

async function rpc(url: string, method: string, params: unknown[]): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json() as { result?: unknown; error?: { message?: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message ?? "error"}`);
  return body.result;
}

const randomAddress = () => newReference();
const usd = (micros: bigint) => `$${(Number(micros) / 1e6).toFixed(2)}`;
const sol = (lamports: bigint) => `${(Number(lamports) / 1e9).toFixed(6)} SOL`;

// ---------------------------------------------------------------------------------------------
// T0: build-only. Phoenix's register build at 32 and 128 positions, simulated; and its HTTP
// isolated-order build, for comparison with the SDK path. No keys, nothing signed or sent.

async function t0(): Promise<void> {
  const rpcUrl = env.SOLANA_RPC_URL?.trim() || PUBLIC_RPC;
  const authority = args[0] ?? randomAddress();
  // Simulation needs a fee payer with SOL; nothing is signed, so any funded wallet will do. This
  // one is Phoenix's own app sponsor, from the design note's recorded transactions.
  const payer = args[1] ?? "H9xURRqqPLc7QNaRZPC4onpKbUdpXexEPcxkCQxFsYr7";
  const base = executionConfig.phoenix.api;
  console.log(`T0: build-only, authority ${authority} (no SOL, nobody holds its key), simulation fee payer ${payer}`);
  const post = async (path: string, body: unknown) => {
    const response = await fetch(base + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    return { status: response.status, body: (() => { try { return JSON.parse(text); } catch { return text.slice(0, 500); } })() };
  };
  for (const maxPositions of [32, 128]) {
    const built = await post("/v1/exchange/build-register-ixs", { traderAuthority: authority, txFeePayer: payer, maxPositions });
    console.log(`\nbuild-register-ixs maxPositions ${maxPositions}: HTTP ${built.status}`);
    if (built.status !== 200) {
      console.log(JSON.stringify(built.body));
      continue;
    }
    const { instructions, traderPda, traderOnboarder, includeRegisterTrader } = built.body as {
      instructions: { programId: string; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: number[] }[];
      traderPda: string; traderOnboarder: string; includeRegisterTrader: boolean;
    };
    console.log({ traderPda, traderOnboarder, includeRegisterTrader });
    for (const ix of instructions) {
      console.log(`  ${ix.programId} data ${ix.data.length} bytes (first ${Buffer.from(ix.data.slice(0, 8)).toString("hex")}), ` +
        `accounts ${ix.keys.map((k) => `${k.pubkey.slice(0, 6)}${k.isSigner ? "s" : ""}${k.isWritable ? "w" : ""}`).join(" ")}`);
    }
    try {
      checkRegister(instructions);
      console.log("  only Phoenix and compute budget: yes");
    } catch (error) {
      console.log(`  ${(error as Error).message}`);
    }
    const { value } = await rpc(rpcUrl, "getLatestBlockhash", [{ commitment: "confirmed" }]) as { value: { blockhash: string; lastValidBlockHeight: number } };
    const transaction = compile({
      feePayer: payer, instructions: instructions.map(toInstruction), blockhash: value.blockhash, lastValidBlockHeight: BigInt(value.lastValidBlockHeight),
    });
    const simulated = await rpc(rpcUrl, "simulateTransaction", [transaction, {
      encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed",
      accounts: { encoding: "base64", addresses: [traderPda] },
    }]) as { value: { err: unknown; unitsConsumed?: number; logs?: string[]; accounts?: ({ lamports: number; data: [string, string] } | null)[] } };
    const account = simulated.value.accounts?.[0];
    const size = account ? Buffer.from(account.data[0], "base64").length : null;
    console.log(`  simulate: err ${JSON.stringify(simulated.value.err)}, units ${simulated.value.unitsConsumed}`);
    if (account && size !== null) {
      const rent = await rpc(rpcUrl, "getMinimumBalanceForRentExemption", [size]);
      console.log(`  trader account after: ${size} bytes, ${account.lamports} lamports (rent exemption for that size: ${rent})`);
    } else {
      console.log(`  last logs: ${(simulated.value.logs ?? []).slice(-6).join(" | ")}`);
    }
  }
  for (const side of ["bid", "buy"]) {
    const order = await post("/v1/ix/place-isolated-market-order", { authority, symbol: "SOL", side, numBaseLots: 1, feePayer: authority, transferAmount: 1_000_000 });
    console.log(`\nplace-isolated-market-order side "${side}": HTTP ${order.status}`);
    if (order.status !== 200) {
      console.log(JSON.stringify(order.body).slice(0, 400));
      continue;
    }
    const list = (Array.isArray(order.body) ? order.body : (order.body as { instructions?: unknown[] }).instructions ?? []) as
      { programId: string; keys?: unknown[]; data?: unknown[] }[];
    for (const ix of list) console.log(`  ${ix.programId} accounts ${ix.keys?.length ?? "?"} data ${ix.data?.length ?? "?"} bytes`);
    break;
  }
}

// ---------------------------------------------------------------------------------------------
// T1–T8: real signatures from the test member's wallet.

function live() {
  const ids = loadSignerIds();
  const choice = chooseExecutor({ env: { ...env, BLUFF_LIVE: "1" }, privy: createPrivy(), authorizationKey: loadAuthorizationKey(), ids });
  if (!choice.live) throw new Error(`Set ${choice.missing}`);
  const db = new DatabaseSync(botConfig.databasePath);
  db.exec("PRAGMA busy_timeout = 1000");
  const wallets = new WalletStorage(db);
  const member = (name: string): MemberWallet => {
    const handle = env[name]?.trim();
    const found = handle ? wallets.member(handle) : undefined;
    if (!found || found.signer !== "active") throw new Error(`Set ${name} to a member whose signer is active`);
    return found;
  };
  const chain = createChain(choice.rpcUrl);
  const signer = createSigner({ storage: wallets, privy: choice.privy, authorizationKey: choice.authorizationKey });
  /** A confirmation made for this test alone, so its amount is the test's limit. */
  const reserve = (who: MemberWallet, kind: "basket" | "share", confirmMicros: bigint, amountMicros: bigint) => {
    const { id } = wallets.recordConfirmation({
      handle: who.handle, kind, ref: `live-test-${test}-${randomUUID()}`, amountMicros: confirmMicros, eventId: `live-test-${randomUUID()}`, at: Date.now(),
    });
    const reserved = wallets.reserve(id, amountMicros, Date.now());
    if (!reserved.ok) throw new Error(`Not reserved: ${reserved.reason}`);
    return reserved.reservation;
  };
  const land = (signature: string, lastValidBlockHeight?: bigint) =>
    awaitLanding(chain, signature, { lastValidBlockHeight, timeoutMs: 90_000, pollMs: 2_000 });
  const report = async (signature: string) => {
    const tx = await rpc(choice.rpcUrl, "getTransaction", [signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]) as
      { meta: { fee: number; computeUnitsConsumed?: number; err: unknown; preBalances: number[]; postBalances: number[] }; transaction: { message: { accountKeys: string[]; recentBlockhash: string } } } | null;
    if (!tx) return console.log("  getTransaction: not found yet");
    const keys = tx.transaction.message.accountKeys;
    console.log(`  fee payer ${keys[0]}, fee ${tx.meta.fee}, units ${tx.meta.computeUnitsConsumed}, err ${JSON.stringify(tx.meta.err)}`);
    console.log(`  lamport deltas: ${keys.map((k, i) => `${k.slice(0, 6)} ${tx.meta.postBalances[i]! - tx.meta.preBalances[i]!}`).filter((l) => !l.endsWith(" 0")).join(", ")}`);
  };
  return { db, wallets, choice, member, chain, signer, reserve, land, report };
}

async function signed<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof SignError) {
      console.log(`  signing ${error.code}`);
      return undefined;
    }
    const { status, error: body } = error as { status?: number; error?: { code?: unknown } };
    console.log(`  failed: status ${status ?? "none"}, code ${String(body?.code ?? "none")}, ${(error as Error).message?.slice(0, 200)}`);
    return undefined;
  }
}

async function t1(): Promise<void> {
  const { member, chain, signer, reserve, land, report } = live();
  const payer = member("BLUFF_TEST_HANDLE");
  const other = member("BLUFF_TEST_HANDLE_2");
  const ata = await associatedTokenAccount(other.address, USDC_MINT);
  await confirmCost(`at most 1,488,440 lamports of Privy's gas credits (a USDC account for ${other.address})`);
  const before = await chain.lamports(payer.address);
  const reservation = reserve(payer, "basket", 1n, 0n);
  const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
  const create: Instruction = {
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM),
    accounts: [
      { address: address(payer.address), role: AccountRole.WRITABLE_SIGNER }, { address: address(ata), role: AccountRole.WRITABLE },
      { address: address(other.address), role: AccountRole.READONLY }, { address: address(USDC_MINT), role: AccountRole.READONLY },
      { address: address("11111111111111111111111111111111"), role: AccountRole.READONLY }, { address: address(TOKEN_PROGRAM), role: AccountRole.READONLY },
    ],
    data: new Uint8Array([1]),
  };
  const transaction = compile({ feePayer: payer.address, instructions: [...computeBudget(40_000, 10_000n), create], blockhash, lastValidBlockHeight });
  const sent = await signed(() => signer.signAndSend(reservation.id, transaction, { sponsor: true }));
  if (!sent?.signature) return;
  console.log(`  sent ${sent.signature}: ${await land(sent.signature)}; our blockhash was ${blockhash}`);
  await report(sent.signature);
  console.log(`  member lamports ${before} -> ${await chain.lamports(payer.address)}`);
  console.log(`  Privy's record by reference ID: ${JSON.stringify(await findSent(reservation.idempotencyKey).catch((e: Error) => e.message))}`);
}

async function t2(): Promise<void> {
  const { member, choice } = live();
  const who = member("BLUFF_TEST_HANDLE");
  await confirmCost("nothing: a signTransaction Privy's policy should refuse, never broadcast");
  // Straight to Privy, past the guard, which would refuse a System transfer itself.
  const transfer: Instruction = {
    programAddress: address("11111111111111111111111111111111"),
    accounts: [{ address: address(who.address), role: AccountRole.WRITABLE_SIGNER }, { address: address(who.address), role: AccountRole.WRITABLE }],
    data: Uint8Array.from([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]),
  };
  const chain = createChain(choice.rpcUrl);
  const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
  const transaction = compile({ feePayer: who.address, instructions: [transfer], blockhash, lastValidBlockHeight });
  const auth = { authorization_context: { authorization_private_keys: [choice.authorizationKey] } };
  for (const withCaip2 of [false, true]) {
    console.log(`signTransaction of a System transfer${withCaip2 ? ", with caip2" : ""}:`);
    await signed(() => Promise.resolve(choice.privy.wallets().solana().signTransaction(who.walletId, {
      transaction, idempotency_key: randomUUID(), ...auth, ...withCaip2 ? { caip2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" } : {},
    } as Parameters<ReturnType<ReturnType<typeof choice.privy.wallets>["solana"]>["signTransaction"]>[1])).then(() => console.log("  signed: the policy let it through")));
  }
}

async function t3(usdcMicros: bigint): Promise<void> {
  const { member, chain, signer, reserve, land, report } = live();
  const who = member("BLUFF_TEST_HANDLE");
  await confirmCost(`${usd(usdcMicros)} of the test member's USDC, swapped to their own SOL`);
  const before = await chain.lamports(who.address);
  const reservation = reserve(who, "basket", usdcMicros, usdcMicros);
  if (test === "T3B") {
    const done = await signed(() => signer.swapToSol(reservation.id, { slippageBps: executionConfig.swapSlippageBps }));
    if (done) console.log(`  Privy swap action ${done.actionId}; waiting a minute for the SOL`);
    await new Promise((resolve) => setTimeout(resolve, 60_000));
  } else {
    const built = await buildGasSwap({ api: jupiterSwapApi(), chain, member: who.address, usdcMicros });
    console.log(`  quoted ${sol(built.lamportsOut)}`);
    const sent = await signed(() => signer.signAndSend(reservation.id, built.transaction, { sponsor: true }));
    if (!sent?.signature) return;
    console.log(`  sent ${sent.signature}: ${await land(sent.signature)}`);
    await report(sent.signature);
  }
  console.log(`  member SOL ${sol(before)} -> ${sol(await chain.lamports(who.address))}`);
}

async function t4(): Promise<void> {
  const [marketId, outcome = "yes"] = args;
  if (!marketId || (outcome !== "yes" && outcome !== "no")) throw new Error("Usage: T4 <marketId> yes|no");
  const { member, chain, signer, reserve, land, report } = live();
  const who = member("BLUFF_TEST_HANDLE");
  const jupiter = new JupiterClient();
  const deposit = basketConfig.event.deposit;
  const leg = { marketId, outcome, deposit } as EventLeg;
  console.log(`  POST /orders ${env.JUPITER_API_KEY ? "with" : "without"} an API key`);
  const build = await createOrder(jupiter, who.address, leg);
  if ("refused" in build) return console.log(`  order build refused: ${build.refused}`);
  console.log(`  build: max price ${build.maxBuyPriceUsd}, payout ${build.payoutUsd}, signers ${build.requiredSigners.join(", ")}, model ${build.executionModel}`);
  await confirmCost(`${usd(deposit)} of USDC into a ${outcome.toUpperCase()} order on ${marketId}, plus about 0.0059 SOL (0.0042 back once it fills)`);
  const before = await chain.lamports(who.address);
  const reservation = reserve(who, "basket", deposit, deposit);
  const signedOnly = await signed(() => signer.signOnly(reservation.id, build.transaction));
  if (!signedOnly) return;
  const cosigned = (transaction: string) => getTransactionDecoder().decode(Buffer.from(transaction, "base64")).signatures[JUPITER_COSIGNER as never];
  const jupiterBefore = cosigned(build.transaction);
  const jupiterAfter = cosigned(signedOnly.signedTransaction);
  const kept = !!jupiterAfter && Buffer.from(jupiterAfter).equals(Buffer.from(jupiterBefore ?? []));
  console.log(`  Privy kept Jupiter's signature: ${kept}`);
  const final = withMemberSignature(build.transaction, signedOnly.signedTransaction, who.address);
  const signature = memberSignature(final, who.address);
  const started = Date.now();
  console.log(`  /execute: ${await execute(jupiter, final, build.context)}; ${signature}: ${await land(signature, build.lastValidBlockHeight)}`);
  await report(signature);
  for (let i = 0; i < 90; i++) {
    const status = await orderStatus(jupiter, build.orderPubkey);
    if (status === "filled" || status === "failed") {
      console.log(`  order ${status} after ${Math.round((Date.now() - started) / 1000)} s`);
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  console.log(`  member SOL ${sol(before)} -> ${sol(await chain.lamports(who.address))}`);
  jupiter.stop();
}

async function t5(): Promise<void> {
  const { member, chain, signer, reserve, land, report, choice } = live();
  const who = member("BLUFF_TEST_HANDLE");
  const phoenix = phoenixApi();
  const built = await phoenix.buildRegister(who.address);
  checkRegister(built.instructions);
  await confirmCost(`Phoenix onboarding at ${executionConfig.phoenix.maxPositions} positions: its rent (at most 8,371,840 lamports) and about 10,000 lamports of fees, from the member's SOL`);
  const reservation = reserve(who, "basket", 1n, 0n);
  const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
  const transaction = compile({ feePayer: who.address, instructions: built.instructions.map(toInstruction), blockhash, lastValidBlockHeight });
  const signedOnly = await signed(() => signer.signOnly(reservation.id, transaction));
  if (!signedOnly) return;
  const signature = memberSignature(signedOnly.signedTransaction, who.address);
  console.log(`  send-register-ixs: ${JSON.stringify(await phoenix.sendRegister(who.address, signedOnly.signedTransaction))}`);
  console.log(`  ${signature}: ${await land(signature, lastValidBlockHeight)}`);
  await report(signature);
  const [data] = await chain.accounts([built.traderPda]);
  console.log(`  trader account: ${data ? `${data.length} bytes, rent ${await rpc(choice.rpcUrl, "getMinimumBalanceForRentExemption", [data.length])}` : "missing"}`);
}

/** A one-lot leg on `symbol` at `bps` from mark, sized like the basket's own sizePerp. */
async function oneLot(market: PhoenixMarket, side: PerpLeg["side"], limitBps: bigint): Promise<PerpLeg> {
  const stats = await fetch(`${executionConfig.phoenix.api}/v1/markets/stats/latest`).then((r) => r.json()) as { markets?: { symbol: string; mark_price: number }[] };
  const mark = stats.markets?.find((m) => m.symbol === market.symbol)?.mark_price;
  if (!mark) throw new Error("No mark");
  const markMicros = BigInt(Math.round(mark * 1e6));
  const tick = BigInt(market.tickSize) * 10n ** BigInt(market.baseLotsDecimals);
  const raw = markMicros * (10_000n + (side === "long" ? limitBps : -limitBps)) / 10_000n;
  const priceLimit = (side === "long" ? (raw + tick - 1n) / tick : raw / tick) * tick;
  const lotsPerBase = 10n ** BigInt(market.baseLotsDecimals);
  const notional = (priceLimit + lotsPerBase - 1n) / lotsPerBase;
  const collateral = ((notional * 10_007n / 10_000n) + 9_999n) / 10_000n * 10_000n;
  return {
    kind: "perp", symbol: market.symbol, side, numBaseLots: 1n, priceLimit: priceLimit > 0n ? priceLimit : tick, mark: markMicros,
    notional, feeReserve: collateral - notional, collateral, leverage: 1, reason: "live test",
  };
}

async function t6(farFromBook: boolean): Promise<void> {
  const { member, chain, signer, reserve, land, report } = live();
  const who = member("BLUFF_TEST_HANDLE");
  const phoenix = phoenixApi();
  const [keys, markets, all] = await Promise.all([phoenix.keys(), phoenix.markets(), traderAccounts(who.address)]);
  const market = markets.find((m) => m.symbol === "SOL");
  if (!market) throw new Error("No SOL market");
  // T6a bids at one tick, which no ask can fill.
  const leg = farFromBook ? { ...await oneLot(market, "long", 100n), priceLimit: BigInt(market.tickSize) * 10n ** BigInt(market.baseLotsDecimals) } : await oneLot(market, "long", 100n);
  const accounts = await chain.accounts(all.children);
  const child = chooseChild(childFacts(accounts), market.assetId, "long");
  if (!child) throw new Error("No free child");
  await confirmCost(farFromBook
    ? `nothing: a ${usd(leg.collateral)} fill-or-kill bid at one tick, which Privy's simulation should reject`
    : `${usd(leg.collateral)} into a 1-lot isolated SOL long at ${usd(leg.priceLimit)} or better (child ${child.index}${child.register ? ", new" : ""}), plus rent`);
  const reservation = reserve(who, "basket", leg.collateral, leg.collateral);
  const instructions = await openInstructions({ member: who.address, keys, market, leg, child });
  const lookupTables = { [executionConfig.phoenix.lookupTable]: await chain.lookupTable(executionConfig.phoenix.lookupTable) };
  const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
  const withUnits = (units: number) => compile({
    feePayer: who.address, blockhash, lastValidBlockHeight, lookupTables, keepStatic: [USDC_MINT, keys.canonicalMint],
    instructions: [...computeBudget(units, executionConfig.phoenix.computeUnitPriceMicroLamports), ...instructions],
  });
  const units = await unitsFor(chain, withUnits(executionConfig.maxComputeUnits), executionConfig.phoenix.fallbackComputeUnits);
  console.log(`  compute units: ${units}`);
  const sent = await signed(() => signer.signAndSend(reservation.id, withUnits(units), { sponsor: true }));
  if (!sent?.signature) return;
  console.log(`  sent ${sent.signature}: ${await land(sent.signature)}`);
  await report(sent.signature);
  const [after] = await chain.accounts([all.children[child.index - 1]!]);
  console.log(`  child ${child.index}: ${JSON.stringify(childFacts([after ?? null])[0], (_, v) => typeof v === "bigint" ? String(v) : v)}`);
}

async function t7(): Promise<void> {
  const { member, chain, signer, reserve, land, report } = live();
  const who = member("BLUFF_TEST_HANDLE");
  const phoenix = phoenixApi();
  const [keys, markets, all] = await Promise.all([phoenix.keys(), phoenix.markets(), traderAccounts(who.address)]);
  const market = markets.find((m) => m.symbol === "SOL")!;
  const facts = childFacts(await chain.accounts(all.children));
  const held = facts.find((c) => c.positions.some((p) => p.assetId === market.assetId && p.baseLots !== 0n));
  if (!held) return console.log("  no open SOL position to close");
  const lots = held.positions.find((p) => p.assetId === market.assetId)!.baseLots;
  const leg = await oneLot(market, lots > 0n ? "short" : "long", 200n);
  await confirmCost(`Phoenix's taker fee on closing ${lots} lots of SOL in child ${held.index}; the collateral moves to the cross account`);
  const reservation = reserve(who, "basket", 1n, 0n);
  const instructions = await closeInstructions({ member: who.address, keys, market, childIndex: held.index, positionLots: lots, priceLimit: leg.priceLimit });
  const lookupTables = { [executionConfig.phoenix.lookupTable]: await chain.lookupTable(executionConfig.phoenix.lookupTable) };
  const { blockhash, lastValidBlockHeight } = await chain.latestBlockhash();
  const transaction = compile({
    feePayer: who.address, blockhash, lastValidBlockHeight, lookupTables,
    instructions: [...computeBudget(executionConfig.phoenix.fallbackComputeUnits, executionConfig.phoenix.computeUnitPriceMicroLamports), ...instructions],
  });
  const sent = await signed(() => signer.signAndSend(reservation.id, transaction, { sponsor: true }));
  if (!sent?.signature) return;
  console.log(`  sent ${sent.signature}: ${await land(sent.signature)}`);
  await report(sent.signature);
}

async function t8(): Promise<void> {
  const { member, chain, signer, reserve, land, report } = live();
  const payer = member("BLUFF_TEST_HANDLE");
  const recipient = member("BLUFF_TEST_HANDLE_2");
  const amount = 10_000n;
  const reference = newReference();
  await confirmCost(`${usd(amount)} of USDC from the test member to ${recipient.address}, with reference ${reference}`);
  const reservation = reserve(payer, "share", amount, amount);
  const built = await buildShare({ chain, member: payer.address, recipient: recipient.address, amountMicros: amount, reference });
  const sent = await signed(() => signer.signAndSend(reservation.id, built.transaction, { sponsor: true, usdcDestination: built.destination }));
  if (!sent?.signature) return;
  console.log(`  sent ${sent.signature}: ${await land(sent.signature)}`);
  await report(sent.signature);
  console.log(`  found by reference: ${(await chain.signaturesFor(reference)).includes(sent.signature)}`);
}

const tests: Record<string, () => Promise<void>> = {
  T0: t0, T1: t1, T2: t2, T3: () => t3(500_000n), T3B: () => t3(510_000n), T4: t4, T5: t5, T6A: () => t6(true), T6: () => t6(false), T7: t7, T8: t8,
};

const run = tests[test];
if (!run) {
  console.log(`Usage: npm run live:test -w server -- ${Object.keys(tests).join("|")}`);
  process.exitCode = 1;
} else {
  try {
    await run();
  } catch (error) {
    console.error(`${test} stopped: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
