// The one nav every page shares: the lockup left; Dashboard, Access and the pale-sage "Text focal" right. Borderless
// over the page at the top, then the canvas with a hairline once the page scrolls. The page it's on is marked current,
// and /setup drops the action that would only link back to itself.
import { useEffect, useState } from "react";
import mark from "../../../docs/brand/focal-mark-mid.svg";
import "./brand.css";

export type NavPage = "/dashboard" | "/access" | "/setup";

const LINKS: readonly { label: string; href: NavPage }[] = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "Access", href: "/access" },
];

export function SiteNav({ current }: { current?: NavPage }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      setScrolled(window.scrollY > 8);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <header className={`nav brand${scrolled ? " nav-scrolled" : ""}`}>
      <a className="nav-skip" href="#main">
        Skip to content
      </a>
      <nav className="nav-row" aria-label="main">
        <a className="lockup" href="/" aria-label="focal home">
          <img src={mark} alt="" width={26} height={26} />
          <span>focal</span>
        </a>
        <div className="nav-links">
          {LINKS.map((l) => (
            <a key={l.href} className="nav-link" href={l.href} aria-current={current === l.href ? "page" : undefined}>
              {l.label}
            </a>
          ))}
          {current !== "/setup" && (
            <a className="btn-primary btn-sm" href="/setup">
              Text focal
            </a>
          )}
        </div>
      </nav>
    </header>
  );
}
