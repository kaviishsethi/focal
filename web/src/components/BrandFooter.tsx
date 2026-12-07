// The lockup and the site links.
import mark from "../../../docs/brand/focal-mark-mid.svg";
import "./brand.css";

const PRODUCT_ROUTES = [
  { label: "dashboard", href: "/dashboard" },
  { label: "public takes", href: "/#public-takes" },
];

const ACCOUNT_ROUTES = [
  { label: "setup", href: "/setup" },
  { label: "access", href: "/access" },
];

export function BrandFooter() {
  return (
    <footer className="bf brand">
      <div className="bf-inner">
        <div className="bf-top">
          <div className="bf-brand">
            <a href="/" aria-label="focal home" className="bf-lockup">
              <img src={mark} alt="" width={24} height={24} />
              <span>focal</span>
            </a>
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
      </div>
    </footer>
  );
}
