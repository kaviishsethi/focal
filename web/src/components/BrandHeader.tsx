// The one nav every consumer page shares: the lockup left, a couple of links and one action right.
// Transparent at the top of the page (over the obsidian stage when `dark`), then a raised card surface with a hairline
// once the page scrolls.
import { useEffect, useState } from "react";
import wordmarkDark from "../../../docs/brand/bluff-wordmark-dark.svg";
import wordmarkLight from "../../../docs/brand/bluff-wordmark-light.svg";
import "./brand.css";

export interface NavLink {
  label: string;
  href: string;
}

const DEFAULT_LINKS: readonly NavLink[] = [{ label: "live demo", href: "/demo" }];

/**
 * `auto` follows the visitor's light or dark scheme (the dashboard); `dark` sits over an obsidian stage until scrolled;
 * `night` stays dark scrolled or not (the board, a member's profile and a receipt).
 */
export function BrandHeader(props: { dark?: boolean; auto?: boolean; night?: boolean; links?: readonly NavLink[]; action?: NavLink | false }) {
  const [raised, setRaised] = useState(false);
  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      setRaised(window.scrollY > 8);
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
  const overDark = (Boolean(props.dark) && !raised) || Boolean(props.night);
  const action = props.action ?? { label: "open dashboard", href: "/dashboard" };
  return (
    <header className={`bh brand${props.auto ? " brand-auto" : ""}${overDark ? " brand-dark" : ""}${overDark && !props.night ? " bh-over-dark" : ""}${raised ? " bh-raised" : ""}`}>
      <nav className="bh-inner" aria-label="main">
        <a className="bh-lockup" href="/" aria-label="bluff home">
          {props.auto && !overDark ? (
            <picture>
              <source srcSet={wordmarkDark} media="(prefers-color-scheme: dark)" />
              <img src={wordmarkLight} alt="bluff" width={73} height={28} />
            </picture>
          ) : (
            <img src={overDark ? wordmarkDark : wordmarkLight} alt="bluff" width={73} height={28} />
          )}
        </a>
        <div className="bh-links">
          {(props.links ?? DEFAULT_LINKS).map((l) => (
            <a key={l.href} className="bh-link" href={l.href}>
              {l.label}
            </a>
          ))}
          {action && <a className="bh-action" href={action.href}>
            {action.label}
          </a>}
        </div>
      </nav>
    </header>
  );
}
