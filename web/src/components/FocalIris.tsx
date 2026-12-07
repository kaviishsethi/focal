// The phyllotaxis iris, live: 300 dots resolve from the rim inward like a lens pulling focus, gently breathe on a calm
// concentric aperture wave, track a mouse pointer with damped spring parallax, and snap a rangefinder focus-lock pulse
// on click/tap. Reduced motion gets the crisp still mark.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { IRIS, irisDots } from "../lib/dots.ts";
import "./dots.css";

/** Bands of dots that shift together: enough that the step between neighbours stays under a pixel. */
const BANDS = 6;
/** How far the pupil leans, in iris units (the clear ring is 6 wide). */
const LEAN = 4.4;

const DOTS = irisDots(300);
const BANDED = Array.from({ length: BANDS }, (_, b) => DOTS.filter((d) => Math.min(BANDS - 1, Math.floor(d.depth * BANDS)) === b));

export function FocalIris({ className }: { className?: string }) {
  const svg = useRef<SVGSVGElement>(null);
  const bands = useRef<(SVGGElement | null)[]>([]);
  const [pulseKey, setPulseKey] = useState(0);
  const [visible, setVisible] = useState(true);
  const pulseTimer = useRef<number>(0);

  useEffect(() => {
    const el = svg.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting)), { threshold: 0.05 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const el = svg.current;
    if (!el || !window.matchMedia || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    let lastTs = 0;
    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;

    const tick = (ts: number) => {
      frame = 0;
      const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 1 / 60;
      lastTs = ts;
      const alpha = 1 - Math.exp(-9 * dt);
      const dx = targetX - curX;
      const dy = targetY - curY;
      curX += dx * alpha;
      curY += dy * alpha;
      const settled = Math.hypot(dx, dy) < 0.02;
      if (settled) {
        curX = targetX;
        curY = targetY;
        lastTs = 0;
      }
      // The pupil (last group) leans fully; each band out toward the rim leans less.
      bands.current.forEach((g, b) => {
        const f = b === BANDS ? 1 : 1 - (b + 0.5) / BANDS;
        if (g) g.style.transform = `translate(${(curX * f).toFixed(2)}px, ${(curY * f).toFixed(2)}px)`;
      });
      if (!settled) frame = requestAnimationFrame(tick);
    };
    const wake = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const box = el.getBoundingClientRect();
      const dx = e.clientX - (box.left + box.width / 2);
      const dy = e.clientY - (box.top + box.height / 2);
      const d = Math.hypot(dx, dy);
      if (d > 0) {
        const m = (LEAN * d) / (d + 240);
        targetX = (dx / d) * m;
        targetY = (dy / d) * m;
      } else {
        targetX = 0;
        targetY = 0;
      }
      wake();
    };
    const onOut = (e: PointerEvent) => {
      if (e.relatedTarget) return;
      targetX = 0;
      targetY = 0;
      wake();
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerout", onOut);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerout", onOut);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => () => {
    if (pulseTimer.current) window.clearTimeout(pulseTimer.current);
  }, []);

  const triggerPulse = () => {
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setPulseKey((k) => k + 1);
    if (pulseTimer.current) window.clearTimeout(pulseTimer.current);
    pulseTimer.current = window.setTimeout(() => setPulseKey(0), 760);
  };

  const c = IRIS.size / 2;
  return (
    <svg
      ref={svg}
      className={`iris${!visible ? " iris-idle" : ""}${pulseKey > 0 ? " iris-locking" : ""}${className ? ` ${className}` : ""}`}
      viewBox={`0 0 ${IRIS.size} ${IRIS.size}`}
      aria-hidden="true"
      onClick={triggerPulse}
    >
      {BANDED.map((dots, b) => {
        const ringDelay = `${Math.round(((BANDS - 1 - b) / BANDS) * 1050)}ms`;
        const lockDelay = `${Math.round(((BANDS - 1 - b) / BANDS) * 240)}ms`;
        return (
          <g key={b} className="iris-band" ref={(g) => void (bands.current[b] = g)}>
            <g className="iris-ring" style={{ "--ring-delay": ringDelay, "--lock-delay": lockDelay } as CSSProperties}>
              {dots.map((d, i) => (
                <circle key={i} className="iris-dot" cx={d.x.toFixed(2)} cy={d.y.toFixed(2)} r={d.r.toFixed(2)} style={{ "--delay": `${Math.round((1 - d.depth) * 480)}ms` } as CSSProperties} />
              ))}
            </g>
          </g>
        );
      })}
      <g className="iris-band" ref={(g) => void (bands.current[BANDS] = g)}>
        <g className="iris-ring iris-pupil-ring" style={{ "--ring-delay": "1150ms", "--lock-delay": "280ms" } as CSSProperties}>
          <circle className="iris-pupil" cx={c} cy={c} r={IRIS.pupil} />
        </g>
      </g>
    </svg>
  );
}
