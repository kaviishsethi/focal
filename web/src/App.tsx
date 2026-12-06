// Bluff posts one link: /setup. /access is where a member pauses or removes Bluff afterwards.
// /r, /g, /t and /demo are the public side: a receipt, a group's board, a take's card and the live playground.
// /pay/:id is the read-only payment receipt/status page for a payment's payer and payee.
// /dashboard is a member's baskets and fades (the demo account's without signing in). / is the landing page.
import { Access } from "./screens/Access.tsx";
import { Board } from "./screens/Board.tsx";
import { Dashboard } from "./screens/Dashboard.tsx";
import { Demo } from "./screens/Demo.tsx";
import { Landing } from "./screens/Landing.tsx";
import { Pay } from "./screens/Pay.tsx";
import { Receipt } from "./screens/Receipt.tsx";
import { Setup } from "./screens/Setup.tsx";
import { Take } from "./screens/Take.tsx";

export function App({ path = window.location.pathname + window.location.search }: { path?: string }) {
  const url = new URL(path, "https://bluff.invalid");
  const route = url.pathname.replace(/\/+$/, "");
  // A link sent to a Telegram member or an iMessage email carries ?t=, to tie that chat to them.
  if (route === "/setup") return <Setup linkToken={url.searchParams.get("t")} />;
  if (route === "/access") return <Access />;
  if (route === "/demo") return <Demo />;
  if (route === "/dashboard") return <Dashboard />;
  const takeId = /^\/t\/([^/]+)$/.exec(route)?.[1];
  if (takeId) return <Take id={decode(takeId)} />;
  const receiptId = /^\/r\/([^/]+)$/.exec(route)?.[1];
  if (receiptId) return <Receipt id={decode(receiptId)} />;
  const payId = /^\/pay\/([^/]+)$/.exec(route)?.[1];
  if (payId) return <Pay id={decode(payId)} />;
  const groupId = /^\/g\/([^/]+)$/.exec(route)?.[1];
  if (groupId) return <Board groupId={decode(groupId)} />;
  return <Landing />;
}

/** A path segment back to text. A malformed escape falls back to the raw segment. */
function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
