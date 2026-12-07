// Minimal top nav: the focal lockup on the left and a single Get started CTA on the right (or Dashboard while on /setup).
import { useEffect, useState } from "react";
import mark from "../../../docs/brand/focal-mark-mid.svg";
import "./brand.css";

export type NavPage = "/dashboard" | "/access" | "/setup";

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
          {current === "/setup" ? (
            <a className="nav-link" href="/dashboard">
              Dashboard
            </a>
          ) : (
            <a className="btn-primary btn-sm" href="/setup">
              Get started
            </a>
          )}
        </div>
      </nav>
    </header>
  );
}
