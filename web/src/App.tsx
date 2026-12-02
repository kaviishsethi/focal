// Bluff posts one link: /setup. /access is where a member pauses or removes Bluff afterwards.
import { Access } from "./screens/Access.tsx";
import { Setup } from "./screens/Setup.tsx";
import { Header } from "./ui.tsx";

export function App({ path = window.location.pathname + window.location.search }: { path?: string }) {
  const url = new URL(path, "https://bluff.invalid");
  const route = url.pathname.replace(/\/+$/, "");
  // A link sent to a Telegram member or an iMessage email carries ?t=, to tie that chat to them.
  if (route === "/setup") return <Setup linkToken={url.searchParams.get("t")} />;
  if (route === "/access") return <Access />;
  return (
    <main className="page">
      <Header />
      <p className="page-note">open the setup link from bluff.</p>
    </main>
  );
}
