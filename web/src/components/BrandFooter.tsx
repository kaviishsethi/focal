// The footer every public page ends on: the lockup, the product's three routes, and the one line that says what focal
// is not. `illustrative` adds that the page's own figures are examples (the landing's are).
import mark from "../../../docs/brand/focal-mark-mid.svg";
import "./brand.css";

const PRODUCT = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "Setup", href: "/setup" },
  { label: "Access", href: "/access" },
] as const;

export function BrandFooter({ illustrative = false }: { illustrative?: boolean }) {
  return (
    <footer className="ft brand">
      <div className="ft-row">
        <a href="/" aria-label="focal home" className="lockup">
          <img src={mark} alt="" width={24} height={24} />
          <span>focal</span>
        </a>
        <nav aria-label="site">
          <ul className="ft-links">
            {PRODUCT.map((r) => (
              <li key={r.href}>
                <a href={r.href}>{r.label}</a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
      <div className="ft-base">
        <p>
          focal is software, not a broker or investment adviser.{illustrative && " Illustrative figures on this page."}
        </p>
        <p className="num">© 2026 focal</p>
      </div>
    </footer>
  );
}
