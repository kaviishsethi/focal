// Bluff posts one link: /setup. /access is where a member pauses or removes Bluff afterwards.
// /r, /g and /demo are the public side: a receipt, a group's board and the live playground.
import chip from "../../docs/brand/bluff-poker-face.svg";
import { Header } from "./ui.tsx";
import { Access } from "./screens/Access.tsx";
import { Board } from "./screens/Board.tsx";
import { Demo } from "./screens/Demo.tsx";
import { Receipt } from "./screens/Receipt.tsx";
import { Setup } from "./screens/Setup.tsx";

export function App({ path = window.location.pathname + window.location.search }: { path?: string }) {
  const url = new URL(path, "https://bluff.invalid");
  const route = url.pathname.replace(/\/+$/, "");
  // A link sent to a Telegram member or an iMessage email carries ?t=, to tie that chat to them.
  if (route === "/setup") return <Setup linkToken={url.searchParams.get("t")} />;
  if (route === "/access") return <Access />;
  if (route === "/demo") return <Demo />;
  const receiptId = /^\/r\/([^/]+)$/.exec(route)?.[1];
  if (receiptId) return <Receipt id={decode(receiptId)} />;
  const groupId = /^\/g\/([^/]+)$/.exec(route)?.[1];
  if (groupId) return <Board groupId={decode(groupId)} />;
  return <Landing />;
}

function Landing() {
  return (
    <main className="landing">
      <Header />
      <section className="landing-card">
        <img className="landing-chip" src={chip} alt="" width={96} height={96} />
        <h1 className="landing-title">put your money where your mouth is.</h1>
        <p className="landing-sub">bluff sits in your group chat, hears the take, builds the basket, and keeps score.</p>
        <p className="landing-note">open the setup link from bluff.</p>
        <div className="landing-actions">
          <a className="button-primary" href="/demo">
            try the live demo
          </a>
          <a className="button-ghost" href="/g/demo-harbor-crew">
            group scoreboard
          </a>
        </div>
      </section>
      <p className="landing-foot">no app. no wallet pop-ups. one link, once.</p>
    </main>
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
