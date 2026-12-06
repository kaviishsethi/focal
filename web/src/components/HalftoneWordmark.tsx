import { useEffect, useId, useRef, useState } from "react";

export interface HalftoneWordmarkProps {
  className?: string;
}

/** The letters of the official wordmark (docs/brand/bluff-wordmark-dark.svg), without the mark. */
const LETTERS =
  "M502 126h48v260h-48ZM592 206A90 90 0 1 1 592 386A90 90 0 1 1 592 206ZM592 254A42 42 0 1 0 592 338A42 42 0 1 0 592 254ZM716 126h48v260h-48ZM798 296H846A42 42 0 0 0 930 296H978A90 90 0 0 1 798 296ZM798 206h48v90h-48ZM930 206h48v180h-48ZM1034 202h48v184h-48ZM1034 202A76 76 0 0 1 1110 126H1138V174H1110A28 28 0 0 0 1082 202ZM1154 202h48v184h-48ZM1154 202A76 76 0 0 1 1230 126H1258V174H1230A28 28 0 0 0 1202 202ZM1006 206h244v40h-244Z";
/** The letters span 502..1258 × 126..386; the box keeps a margin so no dot or edge ever touches it. */
const PAD = 8;
const VB = { x: 502 - PAD, y: 126 - PAD, w: 756 + PAD * 2, h: 260 + PAD * 2 };
const TAU = Math.PI * 2;
const BONE = "#F3F0EA";
const TINT = "rgba(243,240,234,.035)";
/** The cursor lens warms dots from bone through ember to crimson; a straight blend reads pink. */
const EMBER = ["#F3F0EA", "#EFC9B2", "#E99272", "#E05A44", "#D7263D"];
/** Seconds on screen before the drift has eased to a stop; it slows over the last DRIFT_EASE. */
const DRIFT_FOR = 4.5;
const DRIFT_EASE = 1.5;
/** Lens strength below which it counts as gone (about 1.3 s after the pointer leaves). */
const LENS_OFF = 0.0015;

const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function animatable(): boolean {
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return false; // no canvas in Vitest
  return !(typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

/**
 * The footer wordmark at full container width, filled with a halftone that drifts for its first
 * few seconds on screen and then rests, and whose dots swell and warm toward crimson under the
 * cursor. Frames run only while something moves and the wordmark is on screen (WCAG 2.2.2).
 * Reduced motion (and jsdom) get the same letters as a static dot pattern in SVG.
 */
export function HalftoneWordmark({ className }: HalftoneWordmarkProps) {
  const [live, setLive] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pattern = `hw-dots-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  useEffect(() => {
    setLive(animatable());
  }, []);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!live || !cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const letters = new Path2D(LETTERS);

    let w = 0, h = 0, dpr = 1, sc = 1, P = 5.5, R = 2.31;
    let dots = new Float32Array(0);
    let visible = true, raf = 0, last = 0;
    // Seconds of frames run, and the drift's own time, which slows to a stop after DRIFT_FOR.
    let clock = 0, phase = 0;
    // Pointer target, and the lens that eases after it (position and strength).
    let mx = 0, my = 0, over = false;
    let lx = 0, ly = 0, lk = 0;

    function layout() {
      w = cv!.clientWidth;
      h = (w * VB.h) / VB.w;
      if (w < 2 || h < 2) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      sc = w / VB.w;
      P = w < 640 ? 4.5 : 5.5;
      R = P * 0.42;
      cv!.width = Math.round(w * dpr);
      cv!.height = Math.round(h * dpr);
      // Keep only the grid points whose dot can touch a letter.
      const list: number[] = [];
      const gx = (w % P) / 2 + P / 2, gy = (h % P) / 2 + P / 2, rr = P * 0.5;
      const inside = (x: number, y: number) => ctx!.isPointInPath(letters, VB.x + x / sc, VB.y + y / sc);
      ctx!.setTransform(1, 0, 0, 1, 0, 0);
      for (let y = gy; y < h; y += P) {
        for (let x = gx; x < w; x += P) {
          if (inside(x, y) || inside(x + rr, y) || inside(x - rr, y) || inside(x, y + rr) || inside(x, y - rr)) list.push(x, y);
        }
      }
      dots = new Float32Array(list);
    }

    function frame(now: number) {
      raf = 0;
      if (!visible || w < 2) {
        last = 0;
        return;
      }
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now;
      clock += dt;
      const speed = 1 - smooth(DRIFT_FOR - DRIFT_EASE, DRIFT_FOR, clock);
      phase += dt * speed;
      const ease = 1 - Math.exp(-dt * 9);
      lx += (mx - lx) * ease;
      ly += (my - ly) * ease;
      lk += ((over ? 1 : 0) - lk) * (1 - Math.exp(-dt * 5));
      if (!over && lk < LENS_OFF) lk = 0;
      draw(phase);
      // Keep going while the drift is easing out or the lens is still travelling or fading.
      const lensMoving = over ? lk < 0.995 || Math.abs(mx - lx) + Math.abs(my - ly) > 0.3 : lk > 0;
      if (speed > 0 || lensMoving) raf = requestAnimationFrame(frame);
      else last = 0;
    }

    function wake() {
      if (!raf && visible) raf = requestAnimationFrame(frame);
    }

    function draw(t: number) {
      const c = ctx!;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, cv!.width, cv!.height);
      c.save();
      c.setTransform(dpr * sc, 0, 0, dpr * sc, -VB.x * sc * dpr, -VB.y * sc * dpr);
      c.clip(letters);
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      const paths = EMBER.map(() => new Path2D());
      const rMax = P * 0.47;
      const sigma2 = (w < 640 ? 70 : 100) ** 2;
      for (let i = 0; i < dots.length; i += 2) {
        const x = dots[i]!, y = dots[i + 1]!;
        const f =
          0.5 +
          0.5 *
            Math.sin(x * 0.011 + t * 0.32 + Math.sin(y * 0.019 + t * 0.21) * 1.7) *
            Math.cos(y * 0.014 - t * 0.23 + Math.sin(x * 0.006 - t * 0.13) * 1.3);
        let heat = 0;
        if (lk > 0.01) {
          const dx = x - lx, dy = y - ly;
          heat = lk * Math.exp(-(dx * dx + dy * dy) / sigma2);
        }
        const r = Math.min(rMax, R * (0.2 + 0.8 * f) * (1 + 0.7 * heat));
        if (r < 0.35) continue;
        const p = paths[Math.min(EMBER.length - 1, Math.round(heat * (EMBER.length - 1)))]!;
        p.moveTo(x + r, y);
        p.arc(x, y, r, 0, TAU);
      }
      for (let k = 0; k < paths.length; k++) {
        c.fillStyle = EMBER[k]!;
        c.fill(paths[k]!);
      }
      c.restore();
    }

    const onMove = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      mx = e.clientX - r.left;
      my = e.clientY - r.top;
      if (!over) {
        // Enter: the lens appears where the pointer is rather than sliding in from the last exit.
        if (lk < 0.05) {
          lx = mx;
          ly = my;
        }
        over = true;
      }
      wake();
    };
    const onLeave = () => {
      over = false;
      wake();
    };

    layout();
    // A resize clears the canvas, so it always gets one frame (drawn on return if offscreen).
    const ro = typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          layout();
          wake();
        })
      : null;
    ro?.observe(cv);
    const io = typeof IntersectionObserver === "function"
      ? new IntersectionObserver((es) => {
          visible = Boolean(es[0]?.isIntersecting);
          if (visible) wake();
          else {
            cancelAnimationFrame(raf);
            raf = 0;
            last = 0;
          }
        })
      : null;
    io?.observe(cv);
    cv.addEventListener("pointermove", onMove);
    cv.addEventListener("pointerleave", onLeave);
    wake();

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      io?.disconnect();
      cv.removeEventListener("pointermove", onMove);
      cv.removeEventListener("pointerleave", onLeave);
    };
  }, [live]);

  // Both layers share the wordmark's aspect ratio, so the canvas's own pixel size never sets its box.
  const stack = { gridArea: "1 / 1", width: "100%", height: "auto", aspectRatio: `${VB.w} / ${VB.h}`, display: "block" } as const;
  return (
    <div className={className} role="img" aria-label="bluff" style={{ display: "grid", aspectRatio: `${VB.w} / ${VB.h}` }}>
      <svg viewBox={`${VB.x} ${VB.y} ${VB.w} ${VB.h}`} aria-hidden="true" focusable="false" style={stack}>
        {!live && (
          <defs>
            <pattern id={pattern} width="5" height="5" patternUnits="userSpaceOnUse">
              <circle cx="2.5" cy="2.5" r="1.7" fill={BONE} />
            </pattern>
          </defs>
        )}
        <path d={LETTERS} fill={live ? TINT : `url(#${pattern})`} />
      </svg>
      {live && <canvas ref={canvasRef} aria-hidden="true" style={stack} />}
    </div>
  );
}
