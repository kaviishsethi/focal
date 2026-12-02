// A trading call that's rate-limited is never retried, but the shared cooldown still applies to
// every call after it, trades and the catalog's reads alike.
import { expect, it } from "vitest";
import { VenueHttp } from "../../src/venues/http.ts";

it("backs off after a trade's 429 without retrying the trade", async () => {
  let time = 0;
  const calls: string[] = [];
  const http = new VenueHttp("Venue", "https://venue.example", 100, {}, {
    now: () => time,
    sleep: async (ms) => { time += ms; },
    warn: () => {},
    fetch: async (input) => {
      calls.push(new URL(String(input)).pathname);
      return calls.length === 1 ? new Response("{}", { status: 429, headers: { "retry-after": "20" } }) : Response.json({ ok: true });
    },
  });
  expect(await http.send("POST", "/orders", {})).toEqual({ kind: "response", status: 429, body: {} });
  expect(calls).toEqual(["/orders"]);
  // Inside the cooldown nothing leaves: not the next trade, not a read.
  expect(await http.send("POST", "/orders", {})).toEqual({ kind: "not_sent" });
  expect(await http.get("/events")).toBeUndefined();
  expect(calls).toEqual(["/orders"]);
  time += 20_000;
  expect(await http.send("POST", "/orders", {})).toMatchObject({ kind: "response", status: 200 });
  expect(calls).toEqual(["/orders", "/orders"]);
});
