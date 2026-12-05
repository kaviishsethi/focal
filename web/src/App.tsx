// Bluff posts one link: /setup. /access is where a member pauses or removes Bluff afterwards.
// /r, /g, /t and /demo are the public side: a receipt, a group's board (and a member's profile on it), a take's card
// and the live playground. A board link and its profiles carry the group's share key as ?k=.
// /dashboard is a member's baskets and fades (the demo account's without signing in). / is the landing page.
import { Access } from "./screens/Access.tsx";
import { Board } from "./screens/Board.tsx";
import { Dashboard } from "./screens/Dashboard.tsx";
import { Demo } from "./screens/Demo.tsx";
import { Landing } from "./screens/Landing.tsx";
import { Member } from "./screens/Member.tsx";
import { Receipt } from "./screens/Receipt.tsx";
import { Setup } from "./screens/Setup.tsx";
import { Take } from "./screens/Take.tsx";

const receiptRoute = /^\/r\/([^/]+)$/;
const memberRoute = /^\/g\/([^/]+)\/member\/([^/]+)$/;
const boardRoute = /^\/g\/([^/]+)$/;

export function isPublicRecordPath(path: string): boolean {
  const route = path.replace(/\/+$/, "");
  return route === "/demo" || receiptRoute.test(route) || memberRoute.test(route) || boardRoute.test(route);
}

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
  const receiptId = receiptRoute.exec(route)?.[1];
  if (receiptId) return <Receipt id={decode(receiptId)} />;
  const shareKey = url.searchParams.get("k");
  const profile = memberRoute.exec(route);
  if (profile) return <Member groupId={decode(profile[1]!)} memberId={decode(profile[2]!)} shareKey={shareKey} />;
  const groupId = boardRoute.exec(route)?.[1];
  if (groupId) return <Board groupId={decode(groupId)} shareKey={shareKey} />;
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
