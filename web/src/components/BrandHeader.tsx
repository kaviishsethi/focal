// The one nav every consumer page shares: the lockup left, a couple of links and one action right.
// Transparent at the top of the page, then a raised surface with a hairline once the page scrolls.
import { useEffect, useState } from "react";
import mark from "../../../docs/brand/focal-mark-mid.svg";
import "./brand.css";

export interface NavLink {
  label: string;
  href: string;
}

const DEFAULT_LINKS: readonly NavLink[] = [];

export function BrandHeader(props: { links?: readonly NavLink[]; action?: NavLink | false }) {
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
  const action = props.action ?? { label: "open dashboard", href: "/dashboard" };
  return (
    <header className={`bh brand${raised ? " bh-raised" : ""}`}>
      <nav className="bh-inner" aria-label="main">
        <a className="bh-lockup" href="/" aria-label="focal home">
          <img src={mark} alt="" width={26} height={26} />
          <span>focal</span>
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
