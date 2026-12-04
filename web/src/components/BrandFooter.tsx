// The site footer: the dark lockup, the routes, and the one line Bluff always stands by.
import wordmarkDark from "../../../docs/brand/bluff-wordmark-dark.svg";
import { demoGroupId } from "../public-api.ts";
import "./brand.css";

const ROUTES = [
  { label: "demo", href: "/demo" },
  { label: "dashboard", href: "/dashboard" },
  { label: "scoreboard", href: `/g/${demoGroupId}` },
  { label: "setup", href: "/setup" },
  { label: "access", href: "/access" },
];

export function BrandFooter() {
  return (
    <footer className="bf brand brand-dark">
      <div className="bf-inner">
        <a href="/" aria-label="bluff home" className="bf-lockup">
          <img src={wordmarkDark} alt="bluff" width={84} height={32} />
        </a>
        <nav aria-label="site" className="bf-links">
          {ROUTES.map((r) => (
            <a key={r.href} href={r.href}>
              {r.label}
            </a>
          ))}
        </nav>
        <p className="bf-line">bluff never tells anyone what to buy.</p>
      </div>
    </footer>
  );
}
