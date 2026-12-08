// focal's one Privy policy, shared by every member's signer. Privy caps each checked USDC transfer
// at $500. focal's server (storage.ts reserve, sign.ts) enforces the amount confirmed in chat.
//
// Every top-level instruction must hit an ALLOW rule:
//   1. the instruction's program is in PROGRAMS (both signing methods), or
//   2. it's Jupiter's swap program, for the one-time USDC-to-SOL gas swap (signAndSendTransaction only), or
//   3. it's an SPL Token CloseAccount whose destination and authority are the signing wallet itself: the
//      swap's own wSOL account, closed back to the member (signAndSendTransaction only), or
//   4. it's a legacy SPL Token USDC TransferChecked by the wallet, or a payment memo
//      (signAndSendTransaction only). sign.ts binds these to a payment confirmation.
import type { PolicyCreateParams } from "@privy-io/node/resources";
import { MEMO_V2_PROGRAM } from "../receipts/memo.ts";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/** Jupiter's USD collateral mint, which Jupiter Prediction swaps USDC into inside CreateOrder2. */
export const JUPUSD_MINT = "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD";
/** Phoenix's collateral token, which Ember mints from USDC inside a Phoenix deposit. */
export const PHUSD_MINT = "PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const PAYMENT_MEMO_PREFIX = "focal:pay:v1:";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
/** Jupiter prediction: CreateOrder2. */
export const JUPITER_PREDICTION_PROGRAM = "3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp";
/** Phoenix: register trader, sync, deposit, isolated market order. */
export const PHOENIX_PROGRAM = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
/** Ember: converts USDC to Phoenix collateral inside Phoenix's deposit flow. */
export const EMBER_PROGRAM = "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy";
/** Jupiter's swap program (route_v2), for the gas swap only. */
export const JUPITER_SWAP_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

/** The programs a focal-signed transaction may call at the top level, with either signing method. */
export const PROGRAMS = [
  JUPITER_PREDICTION_PROGRAM,
  PHOENIX_PROGRAM,
  EMBER_PROGRAM,
  // Associated Token: creates the member's own token accounts (PhUsd and wSOL for a basket, USDC for a payout).
  ASSOCIATED_TOKEN_PROGRAM,
  COMPUTE_BUDGET_PROGRAM,
] as const;

const METHODS = ["signTransaction", "signAndSendTransaction"] as const;

type Rule = PolicyCreateParams["rules"][number];

export function buildPolicy() {
  return {
    version: "1.0",
    name: "focal calls",
    chain_type: "solana",
    rules: [
      ...METHODS.flatMap((method): Rule[] => [
        {
          name: `${method} listed programs`,
          method,
          action: "ALLOW",
          conditions: [
            { field_source: "solana_program_instruction", field: "programId", operator: "in", value: [...PROGRAMS] },
          ],
        },
      ]),
      ...METHODS.flatMap((method): Rule[] => [
        {
          name: `${method} jupiter swap`,
          method,
          action: "ALLOW",
          conditions: [
            { field_source: "solana_program_instruction", field: "programId", operator: "eq", value: JUPITER_SWAP_PROGRAM },
          ],
        },
      ]),
      ({
        name: "signAndSendTransaction close own token account",
        method: "signAndSendTransaction",
        action: "ALLOW",
        conditions: [
          { field_source: "solana_program_instruction", field: "programId", operator: "eq", value: TOKEN_PROGRAM },
          { field_source: "solana_token_program_instruction", field: "instructionName", operator: "eq", value: "CloseAccount" },
          { field_source: "solana_token_program_instruction", field: "CloseAccount.destination", operator: "eq", value: "{{wallet.address}}" },
          { field_source: "solana_token_program_instruction", field: "CloseAccount.authority", operator: "eq", value: "{{wallet.address}}" },
        ],
      }) satisfies Rule,
      ({
        name: "signAndSendTransaction USDC payment",
        method: "signAndSendTransaction",
        action: "ALLOW",
        conditions: [
          { field_source: "solana_program_instruction", field: "programId", operator: "eq", value: TOKEN_PROGRAM },
          { field_source: "solana_token_program_instruction", field: "instructionName", operator: "eq", value: "TransferChecked" },
          { field_source: "solana_token_program_instruction", field: "TransferChecked.mint", operator: "eq", value: USDC_MINT },
          { field_source: "solana_token_program_instruction", field: "TransferChecked.authority", operator: "eq", value: "{{wallet.address}}" },
          { field_source: "solana_token_program_instruction", field: "TransferChecked.amount", operator: "lte", value: "500000000" },
        ],
      }) satisfies Rule,
      ({
        name: "signAndSendTransaction payment memo",
        method: "signAndSendTransaction",
        action: "ALLOW",
        conditions: [
          { field_source: "solana_program_instruction", field: "programId", operator: "eq", value: MEMO_V2_PROGRAM },
        ],
      }) satisfies Rule,
    ],
  } satisfies PolicyCreateParams;
}
