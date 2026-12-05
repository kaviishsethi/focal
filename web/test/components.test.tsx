import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ConvictionSplit } from "../src/components/ConvictionTicket.tsx";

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
