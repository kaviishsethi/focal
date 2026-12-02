// Bluff posts two kinds of link: /o/<offerId> and /s/<splitId>.
import { OfferSheet } from "./screens/OfferSheet.tsx";
import { SplitPage } from "./screens/SplitPage.tsx";
import { Header } from "./ui.tsx";

export function App({ path = window.location.pathname }: { path?: string }) {
  const [, kind, id] = path.split("/");
  if (kind === "o" && id) return <OfferSheet offerId={decodeURIComponent(id)} />;
  if (kind === "s" && id) return <SplitPage splitId={decodeURIComponent(id)} />;
  return (
    <main className="page">
      <Header />
      <p className="page-note">open a link from bluff.</p>
    </main>
  );
}
