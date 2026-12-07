// focal posts one link: /setup. /access is where a member pauses or removes focal afterwards.
// /pay/:id is the read-only payment receipt for a payment's payer and payee.
import { Access } from "./screens/Access.tsx";
import { Board } from "./screens/Board.tsx";
import { Dashboard } from "./screens/Dashboard.tsx";
import { Landing } from "./screens/Landing.tsx";
import { Member } from "./screens/Member.tsx";
import { Pay } from "./screens/Pay.tsx";
import { Receipt } from "./screens/Receipt.tsx";
import { Setup } from "./screens/Setup.tsx";
import { SiteNav, type NavPage } from "./components/SiteNav.tsx";
import type { ReactNode } from "react";
import { Take } from "./screens/Take.tsx";

const receiptRoute = /^\/r\/([^/]+)$/;
const memberRoute = /^\/g\/([^/]+)\/member\/([^/]+)$/;
const boardRoute = /^\/g\/([^/]+)$/;

const takeRoute = /^\/t\/([^/]+)$/;

export function isPublicPath(path: string): boolean {
  const route = path.replace(/\/+$/, "");
  return route === "" || takeRoute.test(route) || receiptRoute.test(route) || memberRoute.test(route) || boardRoute.test(route);
}

export function App({ path = window.location.pathname + window.location.search }: { path?: string }) {
  const url = new URL(path, "https://focal.invalid");
  const route = url.pathname.replace(/\/+$/, "");
  // A link sent to a Telegram member or an iMessage email carries ?t=, to tie that chat to them; ?fund= prefills top-up.
  if (route === "/setup") {
    return (
      <Flow page="/setup">
        <Setup linkToken={url.searchParams.get("t")} fundAmount={url.searchParams.get("fund")} />
      </Flow>
    );
  }
  if (route === "/access") return <Flow page="/access"><Access /></Flow>;
  if (route === "/dashboard" || route.startsWith("/dashboard/")) return <Dashboard />;
  const takeId = takeRoute.exec(route)?.[1];
  if (takeId) return <Take id={decode(takeId)} />;
  const receiptId = receiptRoute.exec(route)?.[1];
  if (receiptId) return <Receipt id={decode(receiptId)} />;
  const payId = /^\/pay\/([^/]+)$/.exec(route)?.[1];
  if (payId) return <Pay id={decode(payId)} />;
  const shareKey = url.searchParams.get("k");
  const profile = memberRoute.exec(route);
  if (profile) return <Member groupId={decode(profile[1]!)} memberId={decode(profile[2]!)} shareKey={shareKey} />;
  const groupId = boardRoute.exec(route)?.[1];
  if (groupId) return <Board groupId={decode(groupId)} shareKey={shareKey} />;
  return <Landing />;
}

/** /setup and /access: the shared nav over the one-column flow. */
function Flow({ page, children }: { page: NavPage; children: ReactNode }) {
  return (
    <>
      <SiteNav current={page} />
      <div id="main" className="flow-page">
        {children}
      </div>
    </>
  );
}

/** A path segment back to text. A malformed escape falls back to the raw segment. */
function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
