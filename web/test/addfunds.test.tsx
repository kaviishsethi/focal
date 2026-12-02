import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMockBackend } from "../mock/api.ts";
import { MEMBER_ADDRESS } from "../mock/fixtures.ts";
import { MockWalletProvider } from "../mock/wallet.tsx";
import { AddFunds, press } from "../src/screens/AddFunds.tsx";

function renderSheet(initialAmount = "5") {
  const onApplePay = vi.fn();
  const onClose = vi.fn();
  const onSkip = vi.fn();
  const user = userEvent.setup();
  render(
    <MockWalletProvider backend={createMockBackend("signed-in")} onApplePay={onApplePay}>
      <AddFunds initialAmount={initialAmount} onClose={onClose} onSkip={onSkip} />
    </MockWalletProvider>,
  );
  const amount = () => screen.getByTestId("amount").textContent;
  return { user, onApplePay, onClose, onSkip, amount };
}

describe("keypad rules", () => {
  it("types dollars with at most two decimals", () => {
    const typed = (keys: string[]) => keys.reduce(press, "0");
    expect(typed(["2", "5"])).toBe("25");
    expect(typed(["0", "0", "7"])).toBe("7");
    expect(typed(["1", ".", "5", "0", "9"])).toBe("1.50");
    expect(typed([".", ".", "5"])).toBe("0.5");
    expect(typed(["9", "9", "9", "9", "9", "9"])).toBe("99999");
    expect(press("12", "back")).toBe("1");
    expect(press("1", "back")).toBe("0");
  });
});

describe("add funds", () => {
  it("edits the amount on the keypad", async () => {
    const { user, amount } = renderSheet("5");
    expect(amount()).toBe("$5");
    await user.click(screen.getByRole("button", { name: "delete" }));
    expect(amount()).toBe("$0");
    expect(screen.getByRole("button", { name: "Add funds" })).toHaveProperty("disabled", true);
    for (const k of ["2", "5", ".", "5"]) await user.click(screen.getByRole("button", { name: k }));
    expect(amount()).toBe("$25.5");
    expect(screen.getByRole("button", { name: "Add $25.50" })).toBeTruthy();
  });

  it("sets the amount from a chip and pays it with Apple Pay", async () => {
    const { user, amount, onApplePay, onClose } = renderSheet();
    for (const c of ["$10", "$25", "$50"]) expect(screen.getByRole("button", { name: c })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "$100" }));
    expect(amount()).toBe("$100");
    await user.click(screen.getByRole("button", { name: "Add $100" }));
    expect(onApplePay).toHaveBeenCalledWith("100");
    expect(onClose).toHaveBeenCalled();
  });

  it("can be skipped", async () => {
    const { user, onSkip, onApplePay } = renderSheet();
    await user.click(screen.getByRole("button", { name: "skip for now" }));
    expect(onSkip).toHaveBeenCalled();
    expect(onApplePay).not.toHaveBeenCalled();
  });

  it("switches to Send USDC with the address, a QR code and a copy button, and back", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { user } = renderSheet();
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await user.click(screen.getByRole("button", { name: "payment method" }));
    await user.click(screen.getByRole("button", { name: /Send USDC/ }));
    expect(screen.getByText(MEMBER_ADDRESS)).toBeTruthy();
    expect(screen.getByRole("img", { name: "qr code for your address" })).toBeTruthy();
    expect(screen.queryByTestId("amount")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Copy address" }));
    expect(writeText).toHaveBeenCalledWith(MEMBER_ADDRESS);
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "payment method" }));
    await user.click(screen.getByRole("button", { name: /Apple Pay/ }));
    expect(screen.getByTestId("amount")).toBeTruthy();
  });
});
