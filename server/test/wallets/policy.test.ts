import { describe, expect, it } from "vitest";
import { buildPolicy, JUPITER_SWAP_PROGRAM, PROGRAMS, TOKEN_PROGRAM, USDC_MINT } from "../../src/wallets/policy.ts";

const SYSTEM_PROGRAM = "11111111111111111111111111111111";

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
    const usdc = [
      { field_source: "solana_token_program_instruction", field: "instructionName", operator: "eq", value: "TransferChecked" },
      { field_source: "solana_token_program_instruction", field: "TransferChecked.mint", operator: "eq", value: USDC_MINT },
    ];
    expect(JSON.parse(JSON.stringify(policy))).toEqual({
      version: "1.0",
      name: "bluff calls and shares",
      chain_type: "solana",
      rules: [
        ...["signTransaction", "signAndSendTransaction"].flatMap((method) => [
          { name: `${method} listed programs`, method, action: "ALLOW", conditions: [programs] },
          { name: `${method} usdc transfers`, method, action: "ALLOW", conditions: usdc },
        ]),
        {
          name: "signAndSendTransaction jupiter swap", method: "signAndSendTransaction", action: "ALLOW",
          conditions: [{ field_source: "solana_program_instruction", field: "programId", operator: "eq", value: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" }],
        },
        {
          name: "signAndSendTransaction close own token account", method: "signAndSendTransaction", action: "ALLOW",
          conditions: [
            { field_source: "solana_token_program_instruction", field: "instructionName", operator: "eq", value: "CloseAccount" },
            { field_source: "solana_token_program_instruction", field: "CloseAccount.destination", operator: "eq", value: "{{wallet.address}}" },
            { field_source: "solana_token_program_instruction", field: "CloseAccount.authority", operator: "eq", value: "{{wallet.address}}" },
          ],
        },
      ],
    });
  });

  it("allows the swap program and CloseAccount only when Privy broadcasts, CloseAccount only back to the signing wallet", () => {
    const swap = rules.filter((r) => JSON.stringify(r).includes(JUPITER_SWAP_PROGRAM));
    const close = rules.filter((r) => JSON.stringify(r).includes("CloseAccount"));
    expect([...swap, ...close].map((r) => r.method)).toEqual(["signAndSendTransaction", "signAndSendTransaction"]);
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

  it("pins USDC transfers to the USDC mint with no amount condition", () => {
    const token = conditions.filter((c) => c.field_source === "solana_token_program_instruction");
    expect(token.filter((c) => c.field === "TransferChecked.mint").every((c) => c.operator === "eq" && c.value === USDC_MINT)).toBe(true);
    expect(token.filter((c) => !c.field.startsWith("CloseAccount.")).map((c) => c.field).sort())
      .toEqual(["TransferChecked.mint", "TransferChecked.mint", "instructionName", "instructionName", "instructionName"]);
    expect(JSON.stringify(policy)).not.toMatch(/amount|lamports/i);
  });

  it("never allows the whole SPL Token program, the System program or a SOL transfer", () => {
    expect(PROGRAMS).not.toContain(TOKEN_PROGRAM);
    expect(PROGRAMS).not.toContain(SYSTEM_PROGRAM);
    expect(conditions.some((c) => c.field_source === "solana_system_program_instruction")).toBe(false);
    expect(JSON.stringify(policy)).not.toContain(TOKEN_PROGRAM);
    expect(JSON.stringify(policy)).not.toContain(SYSTEM_PROGRAM);
    expect(rules.some((r) => r.method === ("*" as string))).toBe(false);
  });
});
