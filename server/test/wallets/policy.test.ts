import { describe, expect, it } from "vitest";
import { MEMO_V2_PROGRAM } from "../../src/receipts/memo.ts";
import { buildPolicy, JUPITER_SWAP_PROGRAM, PROGRAMS, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from "../../src/wallets/policy.ts";

describe("buildPolicy", () => {
  const policy = buildPolicy();
  const rules = policy.rules;
  const conditions = rules.flatMap((r) => r.conditions as readonly { field_source: string; field: string; operator: string; value: unknown }[]);

  it("is exactly the one shared policy", () => {
    const programs = {
      field_source: "solana_program_instruction",
      field: "programId",
      operator: "in",
      value: [
        "3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp",
        "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih",
        "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy",
        "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
        "ComputeBudget111111111111111111111111111111",
      ],
    };
    expect(JSON.parse(JSON.stringify(policy))).toEqual({
      version: "1.0",
      name: "focal calls",
      chain_type: "solana",
      rules: [
        ...["signTransaction", "signAndSendTransaction"].flatMap((method) => [
          { name: `${method} listed programs`, method, action: "ALLOW", conditions: [programs] },
        ]),
        {
          name: "signTransaction jupiter swap", method: "signTransaction", action: "ALLOW",
          conditions: [{ field_source: "solana_program_instruction", field: "programId", operator: "eq", value: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" }],
        },
        {
          name: "signAndSendTransaction jupiter swap", method: "signAndSendTransaction", action: "ALLOW",
          conditions: [{ field_source: "solana_program_instruction", field: "programId", operator: "eq", value: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" }],
        },
        {
          name: "signAndSendTransaction close own token account", method: "signAndSendTransaction", action: "ALLOW",
          conditions: [
            { field_source: "solana_program_instruction", field: "programId", operator: "eq", value: TOKEN_PROGRAM },
            { field_source: "solana_token_program_instruction", field: "instructionName", operator: "eq", value: "CloseAccount" },
            { field_source: "solana_token_program_instruction", field: "CloseAccount.destination", operator: "eq", value: "{{wallet.address}}" },
            { field_source: "solana_token_program_instruction", field: "CloseAccount.authority", operator: "eq", value: "{{wallet.address}}" },
          ],
        },
        {
          name: "signAndSendTransaction USDC payment", method: "signAndSendTransaction", action: "ALLOW",
          conditions: [
            { field_source: "solana_program_instruction", field: "programId", operator: "eq", value: TOKEN_PROGRAM },
            { field_source: "solana_token_program_instruction", field: "instructionName", operator: "eq", value: "TransferChecked" },
            { field_source: "solana_token_program_instruction", field: "TransferChecked.mint", operator: "eq", value: USDC_MINT },
            { field_source: "solana_token_program_instruction", field: "TransferChecked.authority", operator: "eq", value: "{{wallet.address}}" },
            { field_source: "solana_token_program_instruction", field: "TransferChecked.amount", operator: "lte", value: "500000000" },
          ],
        },
        {
          name: "signAndSendTransaction payment memo", method: "signAndSendTransaction", action: "ALLOW",
          conditions: [{ field_source: "solana_program_instruction", field: "programId", operator: "eq", value: MEMO_V2_PROGRAM }],
        },
      ],
    });
  });

  it("allows the swap program on both signing methods, and CloseAccount only when Privy broadcasts back to the signing wallet", () => {
    const swap = rules.filter((r) => JSON.stringify(r).includes(JUPITER_SWAP_PROGRAM));
    const close = rules.filter((r) => JSON.stringify(r).includes("CloseAccount"));
    expect(swap.map((r) => r.method)).toEqual(["signTransaction", "signAndSendTransaction"]);
    expect(close.map((r) => r.method)).toEqual(["signAndSendTransaction"]);
    expect(close[0]!.conditions.filter((c) => c.field.startsWith("CloseAccount.")).map((c) => c.value)).toEqual(["{{wallet.address}}", "{{wallet.address}}"]);
  });

  it("covers only the two signing methods, with ALLOW rules that each carry conditions", () => {
    expect(new Set(rules.map((r) => r.method))).toEqual(new Set(["signTransaction", "signAndSendTransaction"]));
    for (const rule of rules) {
      expect(rule.action).toBe("ALLOW");
      expect(rule.conditions.length).toBeGreaterThan(0);
    }
  });

  it("lists every allowed program and only those", () => {
    const listed = conditions.filter((c) => c.field_source === "solana_program_instruction" && c.operator === "in");
    expect(listed).toHaveLength(2);
    for (const c of listed) {
      expect(c).toMatchObject({ field: "programId", operator: "in" });
      expect(c.value).toEqual([...PROGRAMS]);
    }
    expect(PROGRAMS).toHaveLength(5);
  });

  it.each([
    [TOKEN_PROGRAM, "TransferChecked", USDC_MINT, "500000000", true],
    [TOKEN_PROGRAM, "TransferChecked", USDC_MINT, "500000001", false],
    [TOKEN_PROGRAM, "TransferChecked", "other mint", "500000000", false],
    [TOKEN_PROGRAM, "Transfer", USDC_MINT, "500000000", false],
    [TOKEN_2022_PROGRAM, "TransferChecked", USDC_MINT, "500000000", false],
    [SYSTEM_PROGRAM, "Transfer", "", "500000000", false],
  ] as const)("evaluates payment instruction %s %s %s at %s as %s", (programId, instructionName, mint, amount, allowed) => {
    const fields: Record<string, string> = {
      programId, instructionName, "TransferChecked.mint": mint, "TransferChecked.authority": "{{wallet.address}}",
      "TransferChecked.amount": amount,
    };
    const accepts = rules.some((rule) => rule.method === "signAndSendTransaction"
      && rule.conditions.every(({ field, operator, value }) => {
        if (operator === "in") return Array.isArray(value) && value.some((entry) => entry === fields[field]);
        if (operator === "lte") return typeof value === "string" && BigInt(fields[field]!) <= BigInt(value);
        return value === fields[field];
      }));
    expect(accepts).toBe(allowed);
  });
});
