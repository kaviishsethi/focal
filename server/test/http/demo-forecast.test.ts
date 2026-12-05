// The demo's simulated receipts board runs through the same lock, grading and standings engine as
// Telegram. It is skipped in a checkout whose social module doesn't yet carry the frozen-call API.
import { describe, expect, it } from "vitest";
import { createDemoSandbox } from "../../src/http/demo-sandbox.ts";
import { SocialStorage } from "../../src/social/index.ts";

const hasForecasts = typeof (SocialStorage.prototype as unknown as { lockForecast?: unknown }).lockForecast === "function";

describe.skipIf(!hasForecasts)("the demo's simulated receipts board", () => {
  it("freezes, grades and boards the opening event calls through the same engine", async () => {
    const sandbox = await createDemoSandbox();
    try {
      const texts = sandbox.state().messages.map(({ text }) => text);
      expect(texts).toContain("dev. you called it. 25 bps decrease resolved YES.");
      expect(texts).toContain("sam. you called it. above 2.8% resolved YES.");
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
