// Bluff's one Privy policy, shared by every member's signer. It has no amounts in it: the amount a
// member confirms in the chat is enforced by Bluff's server (storage.ts reserve, sign.ts).
//
// Every top-level instruction must hit an ALLOW rule. There are two, for each signing method:
//   1. the instruction's program is in PROGRAMS, or
//   2. it's an SPL Token TransferChecked of USDC.
// The SPL Token program itself is not in PROGRAMS (that would also allow Approve, SetAuthority and
// CloseAccount), and neither is the System program, so there is no path for a SOL transfer.
import type { PolicyCreateParams } from "@privy-io/node/resources";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";

/** The programs a Bluff-signed transaction may call at the top level. */
export const PROGRAMS = [
  // Jupiter prediction: CreateOrder2 and ClaimPayout2.
  "3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp",
  // Phoenix: register trader, deposit, isolated market order, withdraw.
  "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih",
  // Ember: converts USDC to Phoenix collateral inside Phoenix's deposit and withdraw flows.
  "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy",
  // Associated Token: creates a token account (the recipient's USDC account on a split payment).
  ASSOCIATED_TOKEN_PROGRAM,
  COMPUTE_BUDGET_PROGRAM,
] as const;

const METHODS = ["signTransaction", "signAndSendTransaction"] as const;

export function buildPolicy() {
  return {
    version: "1.0",
    name: "bluff calls and shares",
    chain_type: "solana",
    rules: METHODS.flatMap((method) => [
      {
        name: `${method} listed programs`,
        method,
        action: "ALLOW",
        conditions: [
          { field_source: "solana_program_instruction", field: "programId", operator: "in", value: [...PROGRAMS] },
        ],
      },
      {
        name: `${method} usdc transfers`,
        method,
        action: "ALLOW",
        conditions: [
          { field_source: "solana_token_program_instruction", field: "instructionName", operator: "eq", value: "TransferChecked" },
          { field_source: "solana_token_program_instruction", field: "TransferChecked.mint", operator: "eq", value: USDC_MINT },
        ],
      },
    ]),
  } as const satisfies PolicyCreateParams;
}
