// Test doubles for the wallet tests: a stand-in for the Privy SDK and real Solana transactions
// built locally. Nothing here reaches Privy, an RPC or a venue.
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getBase64Decoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
} from "@solana/kit";
import { vi } from "vitest";
import { CREATE_ORDER_2, EMBER_DEPOSIT, ROUTE_V2 } from "../../src/wallets/decode.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM, COMPUTE_BUDGET_PROGRAM, EMBER_PROGRAM, JUPITER_PREDICTION_PROGRAM, JUPITER_SWAP_PROGRAM, PHUSD_MINT,
  TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT, WSOL_MINT,
} from "../../src/wallets/policy.ts";
import type { PrivySdk, SignerIds } from "../../src/wallets/privy.ts";
import { memberAccounts } from "../../src/wallets/sign.ts";

// Random ed25519 public keys made for these tests. Nobody holds them.
export const MEMBER = address("BG1Ch1rkDv6473VC31HRJFg7zzfAGvsMGvMnHnAXJK1b");
export const PAYEE = address("9H71btLSR6hAHKCvv9mt7iD1NDbTZHYF6HsWvkSYWtzo");
/** The member's own accounts, as the guard derives them. */
export const OWN = await memberAccounts(MEMBER);
const SOURCE = address(OWN.usdc);
/** The USDC account the test transfers pay: a share's expected destination. */
export const DESTINATION = address("4ttoAm54pccsEAgMt8ggURx4MYemHGP5pA2NFmAH1FCG");
/** A share's Solana Pay reference. */
export const REFERENCE = address("8HjW4mR2vY1cK5nLqT7eXzA3bD9fG6hJ2kM4pS8uV1wQ");
const LOOKUP_TABLE = address("4MsBcjuxE6vTTKoBTabnW6dgaWmvdw9qxVHi5Yvk5Ebi");
export const OTHER_MINT = address("Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB");

/** Another wallet, for the wrong-owner cases. */
export const STRANGER = address("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU");
const filler = address("AJooF3xRkSx1PUC5Y9dNZHy9LMHcx5xKhPxj4iW4jepf");

export const IDS: SignerIds = { keyQuorumId: "kq_bluff", policyId: "pol_bluff" };
export const HANDLE = "+14155552671";
export const WALLET_ID = "wallet_member";

const u64le = (value: bigint) => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, value, true);
  return bytes;
};
const concat = (...parts: (Uint8Array | number[])[]) => Uint8Array.from(parts.flatMap((part) => [...part]));
const borshString = (text: string) => concat([...u64le(BigInt(text.length)).subarray(0, 4)], new TextEncoder().encode(text));
const readonly = (id: string) => ({ address: address(id), role: AccountRole.READONLY });
const writable = (id: string) => ({ address: address(id), role: AccountRole.WRITABLE });

const program = (id: string, data = new Uint8Array([1])): Instruction => ({
  programAddress: address(id),
  accounts: [{ address: MEMBER, role: AccountRole.WRITABLE_SIGNER }],
  data,
});

export const ix = {
  jupiter: () => program("3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp"),
  phoenix: () => program("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih"),
  computeBudget: () => program(COMPUTE_BUDGET_PROGRAM, new Uint8Array([2, 0, 0, 0, 0])),
  /** ComputeBudget SetComputeUnitPrice: [3, micro-lamports u64 LE]. */
  computeUnitPrice(microLamports: bigint): Instruction {
    const data = new Uint8Array(9);
    data[0] = 3;
    new DataView(data.buffer).setBigUint64(1, microLamports, true);
    return program(COMPUTE_BUDGET_PROGRAM, data);
  },
  /** Associated Token create: [1] is CreateIdempotent, [] or [0] plain Create. Accounts: payer, account, owner, mint, System, Token. */
  createTokenAccount({ mint = USDC_MINT, data = [1], account = DESTINATION as string, owner = PAYEE as string }: {
    mint?: string; data?: number[]; account?: string; owner?: string;
  } = {}): Instruction {
    return {
      programAddress: address(ASSOCIATED_TOKEN_PROGRAM),
      accounts: [
        { address: MEMBER, role: AccountRole.WRITABLE_SIGNER },
        { address: address(account), role: AccountRole.WRITABLE },
        { address: address(owner), role: AccountRole.READONLY },
        { address: address(mint), role: AccountRole.READONLY },
        { address: address("11111111111111111111111111111111"), role: AccountRole.READONLY },
        { address: address(TOKEN_PROGRAM), role: AccountRole.READONLY },
      ],
      data: new Uint8Array(data),
    };
  },
  system: () => program("11111111111111111111111111111111", new Uint8Array([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0])),
  /** SPL Token TransferChecked: [12, amount u64 LE, decimals]; source, mint, destination, authority, the reference. */
  transferChecked(amount: bigint, {
    mint = USDC_MINT, decimals = 6, token = TOKEN_PROGRAM, source = SOURCE as string, destination = DESTINATION as string,
    authority = MEMBER as string, reference = REFERENCE as string as string | null,
  } = {}): Instruction {
    const data = new Uint8Array(10);
    data[0] = 12;
    new DataView(data.buffer).setBigUint64(1, amount, true);
    data[9] = decimals;
    return {
      programAddress: address(token),
      accounts: [
        { address: address(source), role: AccountRole.WRITABLE },
        { address: address(mint), role: AccountRole.READONLY },
        { address: address(destination), role: AccountRole.WRITABLE },
        { address: address(authority), role: authority === MEMBER ? AccountRole.READONLY_SIGNER : AccountRole.READONLY },
        ...reference === null ? [] : [{ address: address(reference), role: AccountRole.READONLY }],
      ],
      data,
    };
  },
  approve: (): Instruction => ({
    programAddress: address(TOKEN_PROGRAM),
    accounts: [
      { address: SOURCE, role: AccountRole.WRITABLE },
      { address: DESTINATION, role: AccountRole.READONLY },
      { address: MEMBER, role: AccountRole.READONLY_SIGNER },
    ],
    data: new Uint8Array([4, 1, 0, 0, 0, 0, 0, 0, 0]),
  }),
  token2022Transfer: () => ix.transferChecked(1n, { token: TOKEN_2022_PROGRAM }),
  /** Ember deposit: owner, state, input mint, output mint, input account, output account, vault, Token. */
  emberDeposit(amount: bigint, { owner = MEMBER as string, mint = USDC_MINT, data }: { owner?: string; mint?: string; data?: Uint8Array } = {}): Instruction {
    return {
      programAddress: address(EMBER_PROGRAM),
      accounts: [
        { address: address(owner), role: AccountRole.READONLY_SIGNER },
        readonly("6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz"), readonly(mint), writable(PHUSD_MINT), writable(SOURCE),
        writable(OWN.phusd), writable("FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq"), readonly(TOKEN_PROGRAM),
      ],
      data: data ?? concat(EMBER_DEPOSIT, u64le(amount)),
    };
  },
  /**
   * Jupiter CreateOrder2, laid out as in the recorded orders: accounts 0 and 1 the owner, 4 the
   * position, 5 the order, 8 the deposit mint; data the order ID, then the hashed market ID.
   */
  createOrder2(deposit: bigint, {
    owner = MEMBER as string, mint = USDC_MINT, isBuy = true, isYes = true, name = "8fc6b85bb7ca4f429217de342c7c85cc",
    marketIdHash = "4f860c28479aced2c4d3e20626d54370", maxPrice = 820_000n,
    position = "3CNSjNmnQ2VwpzCgtokCaZfiYG3CTWrByWPGPdg55E2P", order = "9yxJgXsKtu9EpwuJhN5DbizPbfEfjWj7NNd2xkK15XWn",
  } = {}): Instruction {
    return {
      programAddress: address(JUPITER_PREDICTION_PROGRAM),
      accounts: [
        { address: address(owner), role: AccountRole.WRITABLE_SIGNER }, writable(owner),
        { address: filler, role: AccountRole.READONLY_SIGNER },
        readonly("11111111111111111111111111111111"), writable(position),
        writable(order), readonly("7hf2SJETdcPGJA5a9HNBuTsC5Bmm2FkESn3BzozX5NNR"),
        writable("CTJ1x7YDVjDJJRNmhHTxYU3NRR35YXVcaaa119UTzmaW"), readonly(mint), writable("3SMxwNxDEmTKDmVvA3VZzcK6a3VnfiCEvs68U2xLyGFU"),
        readonly(TOKEN_PROGRAM), readonly(ASSOCIATED_TOKEN_PROGRAM), readonly(JUPITER_PREDICTION_PROGRAM),
      ],
      data: concat(CREATE_ORDER_2, borshString(name), borshString(marketIdHash), [isYes ? 1 : 0, isBuy ? 1 : 0],
        u64le(110_210_000n), u64le(maxPrice), u64le(deposit), [0, 0, 0]),
    };
  },
  /** Jupiter route_v2: transfer authority, source, destination, source mint, destination mint, then the route's own accounts. */
  routeV2(inAmount: bigint, destination: string, {
    owner = MEMBER as string, sourceMint = USDC_MINT, destinationMint = WSOL_MINT, source = SOURCE as string,
  } = {}): Instruction {
    return {
      programAddress: address(JUPITER_SWAP_PROGRAM),
      accounts: [
        { address: address(owner), role: AccountRole.READONLY_SIGNER }, writable(source), writable(destination), readonly(sourceMint),
        readonly(destinationMint), readonly(TOKEN_PROGRAM), readonly(TOKEN_PROGRAM), readonly(JUPITER_SWAP_PROGRAM),
      ],
      data: concat(ROUTE_V2, u64le(inAmount), u64le(6_878_922n), [100, 0, 0, 0, 0, 1, 0, 0, 0, 0x9c, 0x10, 0x27, 0, 1]),
    };
  },
  /** SPL Token CloseAccount: account, destination, authority. */
  closeAccount(account: string, { destination = MEMBER as string, authority = MEMBER as string, data = [9] } = {}): Instruction {
    return {
      programAddress: address(TOKEN_PROGRAM),
      accounts: [writable(account), writable(destination), { address: address(authority), role: AccountRole.READONLY_SIGNER }],
      data: new Uint8Array(data),
    };
  },
  otherMintTransfer: (amount: bigint) => ix.transferChecked(amount, { mint: OTHER_MINT }),
};

/** A signed-by-nobody v0 transaction from the member, base64 as the venues and Privy take it. */
export function tx(instructions: Instruction[], { lookupTable = false } = {}): string {
  let message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(MEMBER, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash("EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k"), lastValidBlockHeight: 1n }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  if (lookupTable) {
    message = compressTransactionMessageUsingAddressLookupTables(message, {
      [LOOKUP_TABLE]: [SOURCE, DESTINATION, address(USDC_MINT)] as Address[],
    }) as typeof message;
  }
  const bytes = getTransactionEncoder().encode(compileTransaction(message));
  return getBase64Decoder().decode(bytes);
}

export interface FakeUser {
  userId: string;
  phone?: string;
  wallet?: { id: string; address: string; imported?: boolean } | null;
  wallets?: { id: string; address: string; imported?: boolean }[];
}

/** Stands in for `PrivyClient`. Tokens map to users; each wallet's signers can be set directly. */
export function fakePrivy(users: Record<string, FakeUser> = {}) {
  const signers = new Map<string, { signer_id: string; override_policy_ids?: string[] }[]>();
  const balances = new Map<string, string>();
  const verifyAccessToken = vi.fn(async (token: string) => {
    const user = users[token];
    if (!user) throw new Error("invalid token");
    return { user_id: user.userId };
  });
  const getUser = vi.fn(async (userId: string) => {
    const user = Object.values(users).find((u) => u.userId === userId)!;
    const accounts: unknown[] = [{ type: "email", address: "someone@example.com" }];
    if (user.phone) accounts.push({ type: "phone", phoneNumber: user.phone, verified_at: 1 });
    const userWallets = user.wallets ?? (user.wallet ? [user.wallet] : []);
    userWallets.forEach((w, index) => {
      accounts.push({
        type: "wallet", chain_type: "solana", wallet_client_type: "privy", connector_type: "embedded",
        id: w.id, address: w.address, wallet_index: index, imported: Boolean(w.imported), delegated: false,
      });
    });
    return { linked_accounts: accounts };
  });
  const getWallet = vi.fn(async (walletId: string) => ({ additional_signers: signers.get(walletId) ?? [] }));
  const getBalance = vi.fn(async (walletId: string) => {
    const raw = balances.get(walletId);
    return { balances: raw === undefined ? [] : [{ asset: "usdc", chain: "solana", raw_value: raw, raw_value_decimals: 6 }] };
  });
  const signAndSendTransaction = vi.fn(async (_walletId: string, _input: unknown) => ({ hash: "5igSig" }));
  const signTransaction = vi.fn(async (_walletId: string, input: { transaction: string }) => ({ signed_transaction: input.transaction }));
  const swapExecute = vi.fn(async (_walletId: string, _input: unknown) => ({ id: "action_swap" }));
  const getAction = vi.fn(async (_actionId: string, _params: { wallet_id: string; include?: "steps" }): Promise<{
    status: string; steps?: { type: string; status?: string; transaction_signature?: string | null }[];
  }> => ({ status: "pending", steps: [] }));
  const sdk: PrivySdk = {
    utils: () => ({ auth: () => ({ verifyAccessToken }) }),
    users: () => ({ _get: getUser }),
    wallets: () => ({
      get: getWallet,
      balance: { get: getBalance },
      solana: () => ({ signAndSendTransaction, signTransaction }),
      actions: { get: getAction },
      swaps: () => ({ execute: swapExecute }),
    }),
  };
  return { sdk, signers, balances, verifyAccessToken, getUser, getWallet, signAndSendTransaction, signTransaction, swapExecute, getAction };
}

/** An APIError-shaped failure, as the SDK throws for an HTTP status. */
export function httpError(status: number, message = "error"): Error {
  return Object.assign(new Error(message), { status });
}
