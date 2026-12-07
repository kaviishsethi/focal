// The top nav: a sticky obsidian glass bar. The focal lockup on the left; on the landing (and the public pages without
// a `current`), the page's chapters and the dashboard in the centre, with the one in view marked; and one luminous
// "Text focal" pill on the right (Dashboard instead while on /setup, where you're already starting). While the page's
// own "Text focal" is on screen (`quiet`: the landing's hero), the nav's rests as dark glass, so one key is lit at a time.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useSpring } from "motion/react";
import { SPRING_UI } from "../lib/motion.ts";
import { useFocalMark } from "../lib/theme.ts";
import { ThemeToggle } from "./ThemeToggle.tsx";
import "./brand.css";

export type NavPage = "/dashboard" | "/access" | "/setup";

/** The landing's chapters. Absolute, so they also work from the take and receipt pages. */
const CHAPTERS = [
  { label: "How it works", href: "/#how", id: "how" },
  { label: "Markets", href: "/#venues", id: "venues" },
  { label: "Security", href: "/#security", id: "security" },
] as const;

export function SiteNav({ current, quiet = false }: { current?: NavPage; quiet?: boolean }) {
  const mark = useFocalMark();
  const [scrolled, setScrolled] = useState(false);
  const [inView, setInView] = useState<string | null>(null);
  const chapters = current === undefined;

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

  // Scrollspy: the chapter crossing the band just under the bar. Only where the chapters are on this page.
  useEffect(() => {
    if (!chapters || typeof IntersectionObserver === "undefined") return;
    const sections = CHAPTERS.map((c) => document.getElementById(c.id)).filter((s): s is HTMLElement => !!s);
    if (!sections.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) setInView(e.target.id);
          else setInView((v) => (v === e.target.id ? null : v));
        }
      },
      { rootMargin: "-30% 0px -60% 0px" },
    );
    sections.forEach((s) => io.observe(s));
    return () => io.disconnect();
  }, [chapters]);

  return (
    <header className={`nav brand${scrolled ? " nav-scrolled" : ""}`}>
      <a className="nav-skip" href="#main">
        Skip to content
      </a>
      <nav className="nav-row" aria-label="main">
        <a className="lockup" href="/" aria-label="focal home">
          <img src={mark} alt="" width={28} height={28} />
          <span>focal</span>
        </a>
        {chapters && (
          <div className="nav-center">
            {CHAPTERS.map((c) => (
              <a key={c.id} className="nav-link" href={c.href} aria-current={inView === c.id ? "true" : undefined}>
                {c.label}
              </a>
            ))}
            <a className="nav-link" href="/dashboard">
              Dashboard
            </a>
          </div>
        )}
        <div className="nav-links nav-right">
          <ThemeToggle />
          {current === "/setup" ? (
            <a className="nav-link" href="/dashboard">
              Dashboard
            </a>
          ) : (
            <MagneticLink href="/setup" className={`btn-primary btn-nav${quiet ? " btn-nav-quiet" : ""}`}>
              Text focal
            </MagneticLink>
          )}
        </div>
      </nav>
    </header>
  );
}

/** Whether this pointer can hover and the visitor hasn't asked for less motion. */
function canAttract() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * A link that leans toward a mouse within 80px of it, up to 6px, on spring A, and springs home when it leaves. The lean
 * lives on a wrapper so the link's own press scale stays a plain CSS transition. The same pull lights a specular sheen
 * on the key under the pointer (--sx/--sy, brighter as it closes in), the way a metal card catches a lamp.
 */
export function MagneticLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  const wrap = useRef<HTMLSpanElement>(null);
  const x = useSpring(0, SPRING_UI);
  const y = useSpring(0, SPRING_UI);
  useEffect(() => {
    const el = wrap.current;
    if (!el || !canAttract()) return;
    const sheen = el.querySelector<HTMLElement>(".mag-sheen");
    let frame = 0;
    let last: PointerEvent | null = null;
    let lit = false;
    const apply = () => {
      frame = 0;
      if (!last) return;
      const box = el.getBoundingClientRect();
      const cx = box.left + box.width / 2 - x.get();
      const cy = box.top + box.height / 2 - y.get();
      const dx = last.clientX - cx;
      const dy = last.clientY - cy;
      // Distance from the button's edge, not its centre: the pull starts 80px out from the pill itself.
      const ex = Math.max(0, Math.abs(dx) - box.width / 2);
      const ey = Math.max(0, Math.abs(dy) - box.height / 2);
      const edge = Math.hypot(ex, ey);
      if (edge > 80) {
        x.set(0);
        y.set(0);
        if (lit) sheen?.style.setProperty("--sheen", "0");
        lit = false;
        return;
      }
      const pull = 1 - edge / 80;
      if (sheen) {
        sheen.style.setProperty("--sx", `${Math.round(last.clientX - box.left)}px`);
        sheen.style.setProperty("--sy", `${Math.round(last.clientY - box.top)}px`);
        sheen.style.setProperty("--sheen", (pull * pull).toFixed(3));
        lit = true;
      }
      const len = Math.hypot(dx, dy) || 1;
      x.set((dx / len) * 6 * pull);
      y.set((dy / len) * 6 * pull);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      last = e;
      if (!frame) frame = requestAnimationFrame(apply);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [x, y]);
  return (
    <motion.span ref={wrap} className="mag" style={{ x, y }}>
      <a className={className} href={href}>
        <span className="mag-sheen" aria-hidden="true" />
        {children}
      </a>
    </motion.span>
  );
}
