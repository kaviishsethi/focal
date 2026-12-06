import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConvictionSplit, ConvictionTicket } from "../src/components/ConvictionTicket.tsx";
import { PayoffScrubber } from "../src/components/PayoffScrubber.tsx";

describe("call/fade split", () => {
  it("draws only the empty track when nothing's called or faded, and the callers' share otherwise", () => {
    render(
      <>
        <ConvictionSplit callers={0} faders={0} />
        <ConvictionSplit callers={3} faders={1} />
      </>,
    );
    const empty = screen.getByRole("img", { name: "0 called, 0 faded" });
    expect(empty.classList.contains("split-bar-empty")).toBe(true);
    expect(empty.style.getPropertyValue("--call")).toBe("");
    expect(screen.getByText("0 called")).toBeTruthy();
    expect(screen.getByText("0 faded")).toBeTruthy();

    const split = screen.getByRole("img", { name: "3 called, 1 faded" });
    expect(split.classList.contains("split-bar-empty")).toBe(false);
    expect(split.style.getPropertyValue("--call")).toBe("75%");
  });
});

describe("payoff chart", () => {
  it("signs the breakeven from its rounded value, so no move reads 0% and a move either way keeps its sign", () => {
    // A straight line across the chart that breaks even at `at`. At 0 it's a 1x perp: no move, no P&L.
    const breakingEvenAt = (at: number) => (
      <PayoffScrubber
        key={at}
        curve={{ kind: "moves", points: [{ movePct: -40, pnlUsd: -40 - at }, { movePct: 60, pnlUsd: 60 - at }] }}
        maxLossUsd={20}
        describe={() => ""}
      />
    );
    render(<>{[0, -0.04, -2.5, 2.5].map(breakingEvenAt)}</>);
    expect(screen.getAllByText(/^breakeven /).map((label) => label.textContent)).toEqual([
      "breakeven 0%",
      "breakeven 0%",
      "breakeven −2.5%",
      "breakeven +2.5%",
    ]);
  });
});

describe("conviction ticket", () => {
  it("shows member initials and suppresses unspecified read details", () => {
    const { container } = render(<ConvictionTicket author="@dev" authorAvatar="initial" quote="gold rips" read="bullish gold · unspecified · high" legs={[]} />);
    expect(container.querySelector(".ticket-initial")?.textContent).toBe("d");
    expect(screen.getByText("bullish gold · high")).toBeTruthy();
    expect(screen.queryByText(/unspecified/)).toBeNull();
  });
});

describe("scrubbing with touch or a pen", () => {
  it.each([
    ["touch", "pointercancel"],
    ["pen", "lostpointercapture"],
    ["touch", "pointerup"],
    ["pen", "blur"],
  ])("restores the resting point after a %s gesture ends with %s", (pointerType, event) => {
    render(<PayoffScrubber curve={{ kind: "binary", rightUsd: 8, wrongUsd: -20 }} maxLossUsd={20} describe={() => "payoff"} />);
    const plot = screen.getByRole("slider");
    vi.spyOn(plot, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
    const pointer = { pointerId: 5, pointerType, clientX: 10 };
    fireEvent.pointerDown(plot, pointer);
    expect(plot.getAttribute("aria-valuenow")).toBe("-30");
    if (event === "blur") fireEvent.focusOut(plot);
    else fireEvent(plot, new PointerEvent(event, { ...pointer, bubbles: true }));
    expect(plot.getAttribute("aria-valuenow")).toBe("30");
    fireEvent.pointerMove(plot, pointer);
    expect(plot.getAttribute("aria-valuenow")).toBe("30");
  });
});
