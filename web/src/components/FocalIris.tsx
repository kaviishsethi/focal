// The phyllotaxis iris, live: 300 dots resolve from the rim inward like a lens pulling focus, then the pupil and the
// inner rings lean calmly toward a mouse pointer, the rim holding still. Reduced motion gets the still mark.
import { useEffect, useRef, type CSSProperties } from "react";
import { IRIS, irisDots } from "../lib/dots.ts";
import "./dots.css";

/** Bands of dots that shift together: enough that the step between neighbours stays under a pixel. */
const BANDS = 6;
/** How far the pupil leans, in iris units (the clear ring is 6 wide). */
const LEAN = 4;

const DOTS = irisDots(300);
const BANDED = Array.from({ length: BANDS }, (_, b) => DOTS.filter((d) => Math.min(BANDS - 1, Math.floor(d.depth * BANDS)) === b));

export function FocalIris({ className }: { className?: string }) {
  const svg = useRef<SVGSVGElement>(null);
  const bands = useRef<(SVGGElement | null)[]>([]);

  useEffect(() => {
    const el = svg.current;
    if (!el || !window.matchMedia || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    let target: { x: number; y: number } | null = null;
    const apply = () => {
      frame = 0;
      let lx = 0;
      let ly = 0;
      if (target) {
        const box = el.getBoundingClientRect();
        const dx = target.x - (box.left + box.width / 2);
        const dy = target.y - (box.top + box.height / 2);
        const d = Math.hypot(dx, dy);
        if (d > 0) {
          const m = (LEAN * d) / (d + 260);
          lx = (dx / d) * m;
          ly = (dy / d) * m;
        }
      }
      // The pupil (last group) leans fully; each band out toward the rim leans less.
      bands.current.forEach((g, b) => {
        const f = b === BANDS ? 1 : 1 - (b + 0.5) / BANDS;
        if (g) g.style.transform = `translate(${(lx * f).toFixed(2)}px, ${(ly * f).toFixed(2)}px)`;
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      target = { x: e.clientX, y: e.clientY };
      schedule();
    };
    const onOut = (e: PointerEvent) => {
      if (e.relatedTarget) return;
      target = null;
      schedule();
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerout", onOut);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerout", onOut);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  const c = IRIS.size / 2;
  return (
    <svg ref={svg} className={`iris${className ? ` ${className}` : ""}`} viewBox={`0 0 ${IRIS.size} ${IRIS.size}`} aria-hidden="true">
      {BANDED.map((dots, b) => (
        <g key={b} className="iris-band" ref={(g) => void (bands.current[b] = g)}>
          {dots.map((d, i) => (
            <circle key={i} className="iris-dot" cx={d.x.toFixed(2)} cy={d.y.toFixed(2)} r={d.r.toFixed(2)} style={{ "--delay": `${Math.round((1 - d.depth) * 520)}ms` } as CSSProperties} />
          ))}
        </g>
      ))}
      <g className="iris-band" ref={(g) => void (bands.current[BANDS] = g)}>
        <circle className="iris-pupil" cx={c} cy={c} r={IRIS.pupil} />
      </g>
    </svg>
  );
}
