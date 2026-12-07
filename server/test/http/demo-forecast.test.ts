import { describe, expect, it } from "vitest";
import { createDemoSandbox } from "../../src/http/demo-sandbox.ts";
describe("the demo's simulated receipts board", () => {
  it("freezes, grades and boards the opening event calls through the same engine", async () => {
    const sandbox = await createDemoSandbox();
    try {
      const state = sandbox.state();
      const texts = state.messages.map(({ text }) => text);
      expect(state.board.standings).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "sam", wins: 1 }),
        expect.objectContaining({ name: "jo", losses: 1 }),
      ]));
      expect(state.board.receipts.map(({ verdict }) => verdict?.status)).toEqual(expect.arrayContaining(["right", "wrong", "pending"]));
      expect(texts).toContain("receipt check — dev called yes on 25 bps decrease; it resolved yes.");
      expect(texts).toContain("receipt check — sam called yes on above 2.8%; it resolved yes.");
      expect(texts.some((text) => text.startsWith("receipts board"))).toBe(true);

      const after = await sandbox.sendMessage("sam", "board");
      const board = after.messages.filter(({ senderId }) => senderId === "bluff").at(-1)!.text;
      expect(board.startsWith("receipts board")).toBe(true);
      expect(board).toContain("sam");
      expect(board).toContain("dev");
    } finally {
      await sandbox.stop();
    }
  });
});
