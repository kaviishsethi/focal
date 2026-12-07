// The footer every public page ends on: the lockup and what focal is, the product's routes, its three venues, and the
// one safety line. `illustrative` adds that the page's own figures are examples (the landing's are).
import mark from "../../../docs/brand/focal-mark-mid.svg";
import "./brand.css";

const PRODUCT = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "Set up", href: "/setup" },
  { label: "Access", href: "/access" },
] as const;

const VENUES = ["Jupiter Spot", "Phoenix 1x Perps", "Jupiter Predictions"] as const;

export function BrandFooter({ illustrative = false }: { illustrative?: boolean }) {
  return (
    <footer className="ft brand">
      <div className="ft-grid">
        <div className="ft-brand">
          <a href="/" aria-label="focal home" className="lockup">
            <img src={mark} alt="" width={24} height={24} />
            <span>focal</span>
          </a>
          <p>A proactive Solana investing assistant for iMessage and group chats.</p>
        </div>
        <nav aria-label="site" className="ft-col">
          <h2 className="ft-title">Product</h2>
          <ul>
            {PRODUCT.map((r) => (
              <li key={r.href}>
                <a href={r.href}>{r.label}</a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="ft-col">
          <h2 className="ft-title">Venues</h2>
          <ul>
            {VENUES.map((v) => (
              <li key={v}>{v}</li>
            ))}
          </ul>
        </div>
        <div className="ft-col">
          <h2 className="ft-title">Safety</h2>
          <p>Non-custodial wallet by Privy. Pause or revoke focal anytime.</p>
        </div>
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
