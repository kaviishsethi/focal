// Bluff posts one link: /setup. /access is where a member pauses or removes Bluff afterwards.
import { Access } from "./screens/Access.tsx";
import { Setup } from "./screens/Setup.tsx";
import { Header } from "./ui.tsx";

export function App({ path = window.location.pathname }: { path?: string }) {
  const route = path.replace(/\/+$/, "");
  if (route === "/setup") return <Setup />;
  if (route === "/access") return <Access />;
  return (
    <main className="page">
      <Header />
      <p className="page-note">open the setup link from bluff.</p>
    </main>
  );
}
