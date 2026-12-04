// The site footer: The Tell lockup, structured links, Bluff's rule, and the monumental display wordmark.
import wordmarkDark from "../../../docs/brand/bluff-wordmark-dark.svg";
import { demoGroupId } from "../public-api.ts";
import "./brand.css";

const PRODUCT_ROUTES = [
  { label: "demo", href: "/demo" },
  { label: "dashboard", href: "/dashboard" },
  { label: "scoreboard", href: `/g/${demoGroupId}` },
];

const ACCOUNT_ROUTES = [
  { label: "setup", href: "/setup" },
  { label: "access", href: "/access" },
];

export function BrandFooter() {
  return (
    <footer className="bf brand brand-dark">
      <div className="bf-inner">
        <div className="bf-top">
          <div className="bf-brand">
            <a href="/" aria-label="bluff home" className="bf-lockup">
              <img src={wordmarkDark} alt="bluff" width={84} height={32} />
            </a>
            <p className="bf-line">bluff never tells anyone what to buy.</p>
          </div>
          <nav aria-label="site" className="bf-nav">
            <div className="bf-col">
              <span className="bf-col-title">product</span>
              <div className="bf-links">
                {PRODUCT_ROUTES.map((r) => (
                  <a key={r.href} href={r.href}>
                    {r.label}
                  </a>
                ))}
              </div>
            </div>
            <div className="bf-col">
              <span className="bf-col-title">account</span>
              <div className="bf-links">
                {ACCOUNT_ROUTES.map((r) => (
                  <a key={r.href} href={r.href}>
                    {r.label}
                  </a>
                ))}
              </div>
            </div>
          </nav>
        </div>
        <div className="bf-monument" aria-hidden="true">
          bluff
        </div>
      </div>
    </footer>
  );
}
