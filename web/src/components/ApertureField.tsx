// The hero's one light source: a living phyllotaxis field of ~3,200 golden-angle dots, densest and brightest at the
// iris core and scattering out to the edges. Plain Canvas2D, batched by brightness so a frame is a dozen fills.
//
//   - The core sits on the element marked `data-aperture-anchor` (the chat stage's top edge), so the stage rises out of
//     the light. Dots behind the element marked `data-aperture-calm` (the headline column) dim, so copy sits on void.
//   - The field drifts (a slow swirl, a 9s breath, a per-dot wobble) and leans toward a mouse on a spring; dots near the
//     pointer brighten and swell, like a lens racking focus. Both respond on the next frame.
//   - Each new `pulseKey` converges the field into sharp focus for 650ms (the stage's confirm), and sets
//     `data-focus` on the parent for the CSS glow to flare with it. The same confirm sends one optical shockwave out
//     of the pupil: a luminous front that runs to the far corners over 1.2s, pushing and lighting the dots it passes,
//     with a bloom at the core and a fainter echo ring behind it.
//   - Scrolling the hero away racks the lens: the field is the far plane, so its core lags the page (0.3x) and the
//     spiral opens a few percent, while the stage above it scrolls natively. Read from the canvas box each frame, so
//     scroll itself is never touched.
//   - Reduced motion: one still frame, never a loop. No canvas (jsdom): nothing, and nothing throws. Off screen,
//     in a hidden tab, or `paused`: the loop rests.
import { useEffect, useRef } from "react";
import { context2d } from "../lib/dots.ts";

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const FOCUS_MS = 650;
/** The shockwave: seconds from the pupil to the far corners. On the field's own clock, so it holds while paused. */
const WAVE_S = 1.2;
/** Far-plane parallax: the share of the hero's scroll the core lags by, and how far the spiral opens. */
const LAG = 0.3;
const ZOOM = 0.07;
/** Brightness buckets: one fill each per frame. */
const LEVELS = 14;
/** Spring B (objects): stiffness 220, damping 26. */
const K = 220;
const C = 26;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * Where `el` sits inside `host` in layout px, read through offsets so transforms in flight (the stage's rise, its
 * parallax) never move the core. Falls back to the boxes when `host` isn't on the offset chain.
 */
function within(el: HTMLElement, host: HTMLElement, box: DOMRect) {
  let x = 0;
  let y = 0;
  let n: HTMLElement | null = el;
  while (n && n !== host) {
    x += n.offsetLeft;
    y += n.offsetTop;
    n = n.offsetParent as HTMLElement | null;
  }
  if (n === host) return { left: x, top: y, width: el.offsetWidth, height: el.offsetHeight };
  const r = el.getBoundingClientRect();
  return { left: r.left - box.left, top: r.top - box.top, width: r.width, height: r.height };
}

/** Rise fast to full focus by 30%, hold the crest briefly, release by 100%. */
function focusAt(p: number) {
  if (p <= 0 || p >= 1) return 0;
  if (p < 0.3) return easeOut(p / 0.3);
  return 1 - smooth(0.42, 1, p);
}

/** Light (White Smoke): warm slate to forest green. Dark (True Black): slate to Celery 70. */
function levelStyle(k: number, dark: boolean) {
  const b = k / (LEVELS - 1);
  if (dark) {
    const r = Math.round(148 + (153 - 148) * b);
    const g = Math.round(144 + (179 - 144) * b);
    const bl = Math.round(141 + (131 - 141) * b);
    return `rgba(${r}, ${g}, ${bl}, ${(0.1 + 0.78 * b ** 1.15).toFixed(3)})`;
  }
  const r = Math.round(148 + (72 - 148) * b);
  const g = Math.round(144 + (102 - 144) * b);
  const bl = Math.round(141 + (53 - 141) * b);
  return `rgba(${r}, ${g}, ${bl}, ${(0.12 + 0.62 * b ** 1.15).toFixed(3)})`;
}
const STYLES_LIGHT = Array.from({ length: LEVELS }, (_, k) => levelStyle(k, false));
const STYLES_DARK = Array.from({ length: LEVELS }, (_, k) => levelStyle(k, true));

interface Field {
  w: number;
  h: number;
  cx: number;
  cy: number;
  R: number;
  n: number;
  /** Per dot: base radius from the core, cos/sin of its angle, size, base brightness, wobble phase. */
  rad: Float32Array;
  cos: Float32Array;
  sin: Float32Array;
  size: Float32Array;
  lum: Float32Array;
  phase: Float32Array;
  /** Per frame scratch: x, y, drawn size, bucket. */
  x: Float32Array;
  y: Float32Array;
  s: Float32Array;
  k: Uint8Array;
  calm: { x: number; y: number; rx: number; ry: number } | null;
}

function layout(canvas: HTMLCanvasElement, w: number, h: number): Field {
  const host = canvas.parentElement;
  const box = canvas.getBoundingClientRect();
  const anchorEl = host?.querySelector<HTMLElement>("[data-aperture-anchor]");
  const calmNode = host?.querySelector<HTMLElement>("[data-aperture-calm]");
  const anchor = host && anchorEl ? within(anchorEl, host, box) : null;
  const calmEl = host && calmNode ? within(calmNode, host, box) : null;
  const cx = anchor ? anchor.left + anchor.width / 2 : w / 2;
  const cy = anchor ? anchor.top + Math.min(64, anchor.height * 0.08) : h * 0.62;
  const R = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy)) * 1.04;
  const n = w < 640 ? 1500 : w < 1100 ? 2400 : 3200;
  const f: Field = {
    w,
    h,
    cx,
    cy,
    R,
    n,
    rad: new Float32Array(n),
    cos: new Float32Array(n),
    sin: new Float32Array(n),
    size: new Float32Array(n),
    lum: new Float32Array(n),
    phase: new Float32Array(n),
    x: new Float32Array(n),
    y: new Float32Array(n),
    s: new Float32Array(n),
    k: new Uint8Array(n),
    calm: calmEl
      ? {
          x: calmEl.left + calmEl.width / 2,
          y: calmEl.top + calmEl.height / 2,
          rx: calmEl.width * 0.62,
          ry: calmEl.height * 0.7,
        }
      : null,
  };
  // The core's reach in px: the light falls to the canvas by ~640px out, wherever the field ends.
  const reach = Math.min(R, 640);
  for (let i = 0; i < n; i++) {
    const rn = Math.sqrt((i + 0.5) / n);
    const a = i * GOLDEN;
    const r = rn * R;
    f.rad[i] = r;
    f.cos[i] = Math.cos(a);
    f.sin[i] = Math.sin(a);
    // Dots grow outward from the core and taper again at the far rim, as the mark's do.
    f.size[i] = Math.min(0.55 + 1.55 * Math.sqrt(rn), 0.8 + 5 * (1 - rn));
    // A clear pupil at the very centre, a bright ring around it, then a long fall-off to a quiet floor.
    const pupil = smooth(18, 46, r);
    const core = 1 - smooth(0, reach, r);
    f.lum[i] = pupil * (0.1 + 0.9 * core ** 1.6);
    f.phase[i] = (i * 2.399) % (Math.PI * 2);
  }
  return f;
}

export function ApertureField({ className, pulseKey = 0, paused = false }: { className?: string; pulseKey?: number; paused?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const api = useRef<{ pulse: () => void; setPaused: (p: boolean) => void } | null>(null);

  useEffect(() => {
    const el = canvas.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const reduce = typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let ctx: CanvasRenderingContext2D | null = null;
    let field: Field | null = null;
    let frame = 0;
    let visible = true;
    let held = false;
    let last = 0;
    let clock = 0;
    let focusStart = -1;
    let focusTimer = 0;
    // The shockwave's start on the field's clock, or -1 when none is travelling.
    let waveAt = -1;
    // Pointer in client px (null when away), the lean spring (px), and the lens strength spring (0..1).
    let pointer: { x: number; y: number } | null = null;
    let lx = 0;
    let ly = 0;
    let vx = 0;
    let vy = 0;
    let lens = 0;

    const size = () => {
      const { width, height } = el.getBoundingClientRect();
      if (!(width > 0 && height > 0)) return false;
      ctx = context2d(el, width, height);
      if (!ctx) return false;
      field = layout(el, width, height);
      return true;
    };

    const draw = (dt: number) => {
      if (!ctx || !field) return;
      const f = field;
      const box = el.getBoundingClientRect();
      // The far plane: once the hero scrolls up, the core lags the page and the spiral opens, like a lens racking.
      const scrolled = reduce ? 0 : Math.min(f.h, Math.max(0, -box.top));
      const cx = f.cx;
      const cy = f.cy + scrolled * LAG;
      const zoom = 1 + ZOOM * (scrolled / f.h);
      // Springs: the lean toward the pointer (inner dots lean most), and the lens fading in and out.
      const px = pointer ? pointer.x - box.left : cx;
      const py = pointer ? pointer.y - box.top : cy;
      if (!reduce && dt > 0) {
        const tx = pointer ? Math.max(-28, Math.min(28, (px - cx) * 0.035)) : 0;
        const ty = pointer ? Math.max(-22, Math.min(22, (py - cy) * 0.035)) : 0;
        vx += (K * (tx - lx) - C * vx) * dt;
        vy += (K * (ty - ly) - C * vy) * dt;
        lx += vx * dt;
        ly += vy * dt;
        lens += ((pointer ? 1 : 0) - lens) * (1 - Math.exp(-10 * dt));
      }
      const t = clock;
      const fp = focusStart < 0 ? 0 : focusAt((performance.now() - focusStart) / FOCUS_MS);
      const breathe = 1 + 0.015 * Math.sin((t * Math.PI * 2) / 9);
      const swirl = t * 0.011;
      const cs = Math.cos(swirl);
      const sn = Math.sin(swirl);
      const contract = (1 - 0.18 * fp) * zoom;
      const wob = 1 - fp;
      // The shockwave: a front that decelerates out to the corners, widening and fading as it goes.
      const wp = waveAt < 0 ? 1 : (t - waveAt) / WAVE_S;
      if (wp >= 1) waveAt = -1;
      const waving = wp < 1;
      const front = 22 + (1 - (1 - wp) ** 2.2) * f.R;
      const band = 64 + 120 * wp;
      const amp = waving ? (1 - wp) ** 1.3 : 0;
      const lensR = 220;
      const lensR2 = lensR * lensR;
      const calm = f.calm;
      for (let i = 0; i < f.n; i++) {
        const r0 = f.rad[i]!;
        const rn = r0 / f.R;
        const ca = f.cos[i]! * cs - f.sin[i]! * sn;
        const sa = f.sin[i]! * cs + f.cos[i]! * sn;
        let r = r0 * breathe * contract + (1.2 + 4.5 * rn) * wob * Math.sin(t * 0.7 + f.phase[i]!);
        // Inside the front's band the dots ride the crest outward and light up; elsewhere this costs one compare.
        let crest = 0;
        if (waving) {
          const d = (r - front) / band;
          if (d > -1 && d < 1) {
            const q = 1 - d * d;
            crest = q * q * amp;
            r += 16 * crest;
          }
        }
        const lean = 1 - 0.65 * rn;
        const x = cx + lx * lean + ca * r;
        const y = cy + ly * lean + sa * r;
        let b = f.lum[i]! * (1 + 0.85 * fp) + 0.9 * crest;
        let s = f.size[i]! * (1 - 0.18 * fp) * (1 + 0.6 * crest);
        if (calm) {
          const ex = (x - calm.x) / calm.rx;
          const ey = (y - calm.y) / calm.ry;
          const e = ex * ex + ey * ey;
          if (e < 1) b *= 0.3 + 0.7 * e;
        }
        if (lens > 0.01) {
          const dx = x - px;
          const dy = y - py;
          const d2 = dx * dx + dy * dy;
          if (d2 < lensR2) {
            const q = (1 - Math.sqrt(d2) / lensR) ** 2 * lens;
            b += 0.55 * q;
            s *= 1 + 0.7 * q;
          }
        }
        f.x[i] = x;
        f.y[i] = y;
        f.s[i] = s;
        f.k[i] = Math.min(LEVELS - 1, Math.max(0, Math.round(Math.min(1, b) * (LEVELS - 1))));
      }
      ctx.clearRect(0, 0, f.w, f.h);
      const styles = document.documentElement.dataset.theme === "dark" ? STYLES_DARK : STYLES_LIGHT;
      for (let k = 1; k < LEVELS; k++) {
        ctx.fillStyle = styles[k]!;
        ctx.beginPath();
        for (let i = 0; i < f.n; i++) {
          if (f.k[i] !== k) continue;
          const x = f.x[i]!;
          const y = f.y[i]!;
          if (x < -4 || y < -4 || x > f.w + 4 || y > f.h + 4) continue;
          const s = f.s[i]!;
          ctx.moveTo(x + s, y);
          ctx.arc(x, y, s, 0, Math.PI * 2);
        }
        ctx.fill();
      }
      // The confirm, in light: a bloom at the pupil while the field snaps in, and the shockwave's rings.
      if (fp > 0 || waving) {
        const ox = cx + lx;
        const oy = cy + ly;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        if (fp > 0) {
          const bloom = ctx.createRadialGradient(ox, oy, 0, ox, oy, 170);
          bloom.addColorStop(0, `rgba(212, 245, 196, ${(0.3 * fp).toFixed(3)})`);
          bloom.addColorStop(0.45, `rgba(174, 222, 160, ${(0.09 * fp).toFixed(3)})`);
          bloom.addColorStop(1, "rgba(174, 222, 160, 0)");
          ctx.fillStyle = bloom;
          ctx.fillRect(ox - 170, oy - 170, 340, 340);
        }
        if (waving) {
          // A soft wide halo under a crisp hairline at the front, and a fainter echo two-thirds of the way out.
          ctx.strokeStyle = `rgba(174, 222, 160, ${(0.075 * amp).toFixed(3)})`;
          ctx.lineWidth = 16;
          ctx.beginPath();
          ctx.arc(ox, oy, front, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = `rgba(212, 245, 196, ${(0.5 * amp).toFixed(3)})`;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.arc(ox, oy, front, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = `rgba(212, 245, 196, ${(0.2 * amp).toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(ox, oy, Math.max(0, front * 0.64), 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }
    };

    const running = () => !reduce && visible && !held && !document.hidden;
    const tick = (now: number) => {
      frame = 0;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      clock += dt;
      draw(dt);
      if (running()) frame = requestAnimationFrame(tick);
      else last = 0;
    };
    const wake = () => {
      if (!frame && running()) frame = requestAnimationFrame(tick);
    };

    if (!size()) return;
    draw(0);
    wake();

    let resizeFrame = 0;
    const ro =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (resizeFrame) return;
            resizeFrame = requestAnimationFrame(() => {
              resizeFrame = 0;
              if (size()) draw(0);
            });
          });
    ro?.observe(host);
    const io =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            visible = !!entry?.isIntersecting;
            wake();
          });
    io?.observe(el);
    const onVisibility = () => wake();
    document.addEventListener("visibilitychange", onVisibility);
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch" || reduce) return;
      pointer = { x: e.clientX, y: e.clientY };
      wake();
    };
    const onOut = (e: PointerEvent) => {
      if (e.relatedTarget) return;
      pointer = null;
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerout", onOut);
    // Fonts settling can move the anchor; re-read it once they have.
    document.fonts?.ready.then(() => {
      if (size()) draw(0);
    });

    api.current = {
      pulse: () => {
        if (reduce) return;
        focusStart = performance.now();
        waveAt = clock;
        host.dataset.focus = "on";
        window.clearTimeout(focusTimer);
        focusTimer = window.setTimeout(() => {
          delete host.dataset.focus;
          focusStart = -1;
        }, FOCUS_MS);
        wake();
      },
      setPaused: (p) => {
        held = p;
        wake();
      },
    };

    const onTheme = () => {
      if (size()) draw(0);
    };
    window.addEventListener("focal-theme", onTheme);

    return () => {
      api.current = null;
      if (frame) cancelAnimationFrame(frame);
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      window.clearTimeout(focusTimer);
      delete host.dataset.focus;
      ro?.disconnect();
      io?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerout", onOut);
      window.removeEventListener("focal-theme", onTheme);
    };
  }, []);

  useEffect(() => {
    if (pulseKey > 0) api.current?.pulse();
  }, [pulseKey]);

  useEffect(() => {
    api.current?.setPaused(paused);
  }, [paused]);

  return <canvas ref={canvas} className={`aperture${className ? ` ${className}` : ""}`} aria-hidden="true" />;
}
