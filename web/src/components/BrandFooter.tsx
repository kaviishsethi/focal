// The footer every public page ends on: an architectural four-column grid (the lockup, the product's chapters, the
// account routes, and the safeguards stated once in plain words), the one line that says what focal is not, and a
// monumental `focal` set in the brand's dots that part around a pointer. `illustrative` adds that the page's own
// figures are examples (the landing's are).
import { useEffect, useRef } from "react";
import mark from "../../../docs/brand/focal-mark-mid.svg";
import { context2d } from "../lib/dots.ts";
import "./brand.css";

const PRODUCT = [
  { label: "How it works", href: "/#how" },
  { label: "Markets", href: "/#venues" },
  { label: "Security", href: "/#security" },
] as const;

const ACCOUNT = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "Setup", href: "/setup" },
  { label: "Access", href: "/access" },
] as const;

const SAFEGUARDS = ["Non-custodial Privy wallet", "You confirm every dollar", "Receipts on Solana", "Pause anytime in Access"] as const;

export function BrandFooter({ illustrative = false }: { illustrative?: boolean }) {
  return (
    <footer className="ft brand">
      <div className="ft-grid">
        <div className="ft-brand">
          <a href="/" aria-label="focal home" className="lockup">
            <img src={mark} alt="" width={28} height={28} />
            <span>focal</span>
          </a>
          <p>RWAs, perps, prediction markets, and spot — by text.</p>
        </div>
        <div className="ft-col">
          <p className="ft-label">Product</p>
          <nav aria-label="product">
            <ul className="ft-links">
              {PRODUCT.map((r) => (
                <li key={r.href}>
                  <a href={r.href}>{r.label}</a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        <div className="ft-col">
          <p className="ft-label">Account</p>
          <nav aria-label="site">
            <ul className="ft-links">
              {ACCOUNT.map((r) => (
                <li key={r.href}>
                  <a href={r.href}>{r.label}</a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        <div className="ft-col">
          <p className="ft-label">Safeguards</p>
          <ul className="ft-facts">
            {SAFEGUARDS.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      </div>
      <div className="ft-base">
        <p>
          focal is software, not a broker or investment adviser.{illustrative && " Illustrative figures on this page."}
        </p>
        <p className="num">© 2026 focal</p>
      </div>
      <DotWordmark />
    </footer>
  );
}

/** How far a pointer pushes dots, and how far they part at most. */
const REACH = 120;
const PART = 26;

/**
 * The wordmark as dots: `focal` drawn once to a small offscreen canvas (one pixel per dot cell), and a dot wherever the
 * glyphs cover a cell. A pointer parts the dots around it on a damped follower; they settle home when it leaves, and
 * the loop stops once they have. Reduced motion and touch-less canvases (jsdom) get the still word or nothing.
 */
function DotWordmark() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const reduce = typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let ctx: CanvasRenderingContext2D | null = null;
    let w = 0;
    let h = 0;
    let n = 0;
    let hx = new Float32Array(0);
    let hy = new Float32Array(0);
    let ox = new Float32Array(0);
    let oy = new Float32Array(0);
    let band = new Uint8Array(0);
    let r = 2;
    let frame = 0;
    let last = 0;
    let pointer: { x: number; y: number } | null = null;

    const build = () => {
      const box = el.getBoundingClientRect();
      w = box.width;
      h = box.height;
      if (!(w > 0 && h > 0)) return false;
      ctx = context2d(el, w, h);
      if (!ctx) return false;
      const pitch = Math.max(6, Math.round(w / 190));
      const cols = Math.ceil(w / pitch);
      const rows = Math.ceil(h / pitch);
      const off = document.createElement("canvas");
      off.width = cols;
      off.height = rows;
      const o = off.getContext("2d");
      if (!o) return false;
      const family = getComputedStyle(el).fontFamily || "sans-serif";
      o.font = `700 100px ${family}`;
      const spacing = "letterSpacing" in o;
      if (spacing) (o as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "-6px";
      const fit = (cols * 0.96) / o.measureText("focal").width;
      const size = Math.min(100 * fit, (rows * 1.02) / 0.76);
      o.font = `700 ${size}px ${family}`;
      if (spacing) (o as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${(-0.06 * size).toFixed(2)}px`;
      o.textAlign = "center";
      o.textBaseline = "alphabetic";
      o.fillStyle = "#000";
      o.fillText("focal", cols / 2, rows * 1.0);
      const data = o.getImageData(0, 0, cols, rows).data;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          if (data[(j * cols + i) * 4 + 3]! > 110) {
            xs.push(i * pitch + pitch / 2);
            ys.push(j * pitch + pitch / 2);
          }
        }
      }
      n = xs.length;
      hx = Float32Array.from(xs);
      hy = Float32Array.from(ys);
      ox = new Float32Array(n);
      oy = new Float32Array(n);
      band = new Uint8Array(n);
      const cx = w * 0.5;
      const cy = h * 0.42;
      const rx = w * 0.42;
      const ry = h * 0.62;
      for (let k = 0; k < n; k++) {
        // Combine vertical gradient with a soft radial iris bloom so the centre of the wordmark glows like optical light.
        const dy = hy[k]! / h;
        const dist = Math.hypot((hx[k]! - cx) / rx, (hy[k]! - cy) / ry);
        const lum = Math.max(0, Math.min(1, 1 - dy * 0.52 - dist * 0.36));
        band[k] = lum > 0.66 ? 0 : lum > 0.46 ? 1 : lum > 0.28 ? 2 : 3;
      }
      r = pitch * 0.32;
      return true;
    };

    // Four luminous iris-lit bands peaking well above 4.5:1 on #07090a (fixes L6 contrast), plus bright focal light on moved dots.
    const BANDS = [
      "rgba(212, 245, 196, 0.82)",
      "rgba(232, 244, 224, 0.64)",
      "rgba(236, 243, 228, 0.46)",
      "rgba(212, 245, 196, 0.28)",
    ];
    const LIT = "rgba(224, 255, 210, 0.96)";

    const draw = () => {
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      // Soft iris bloom beneath the dot-matrix letterforms, tying the footer into the hero's single light source.
      const glow = ctx.createRadialGradient(w * 0.5, h * 0.55, 0, w * 0.5, h * 0.55, w * 0.48);
      glow.addColorStop(0, "rgba(174, 222, 160, 0.09)");
      glow.addColorStop(0.55, "rgba(174, 222, 160, 0.03)");
      glow.addColorStop(1, "rgba(174, 222, 160, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
      for (let b = 0; b < 5; b++) {
        ctx.fillStyle = b < 4 ? BANDS[b]! : LIT;
        const rad = b === 4 ? r * 1.14 : r;
        ctx.beginPath();
        for (let k = 0; k < n; k++) {
          const moved = Math.abs(ox[k]!) + Math.abs(oy[k]!) > 2;
          if (b < 4 ? moved || band[k] !== b : !moved) continue;
          const x = hx[k]! + ox[k]!;
          const y = hy[k]! + oy[k]!;
          ctx.moveTo(x + rad, y);
          ctx.arc(x, y, rad, 0, Math.PI * 2);
        }
        ctx.fill();
      }
    };

    const tick = (now: number) => {
      frame = 0;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      const a = 1 - Math.exp(-12 * dt);
      const box = el.getBoundingClientRect();
      const px = pointer ? pointer.x - box.left : -1e4;
      const py = pointer ? pointer.y - box.top : -1e4;
      let moving = false;
      for (let k = 0; k < n; k++) {
        const dx = hx[k]! - px;
        const dy = hy[k]! - py;
        const d = Math.hypot(dx, dy);
        let tx = 0;
        let ty = 0;
        if (d < REACH && d > 0.01) {
          const push = (1 - d / REACH) ** 2 * PART;
          tx = (dx / d) * push;
          ty = (dy / d) * push;
        }
        ox[k]! += (tx - ox[k]!) * a;
        oy[k]! += (ty - oy[k]!) * a;
        if (Math.abs(tx - ox[k]!) + Math.abs(ty - oy[k]!) > 0.05 || tx !== 0) moving = true;
      }
      draw();
      if (moving || pointer) frame = requestAnimationFrame(tick);
      else last = 0;
    };
    const wake = () => {
      if (!frame && !reduce) frame = requestAnimationFrame(tick);
    };

    const start = () => {
      if (build()) draw();
    };
    if (document.fonts?.ready) document.fonts.ready.then(start);
    else start();

    let resizeFrame = 0;
    let lastWidth = 0;
    const ro =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(([entry]) => {
            const width = entry?.contentRect.width ?? 0;
            if (Math.abs(width - lastWidth) < 1 || resizeFrame) return;
            lastWidth = width;
            resizeFrame = requestAnimationFrame(() => {
              resizeFrame = 0;
              start();
            });
          });
    ro?.observe(el);
    const onMove = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
      wake();
    };
    const onLeave = () => {
      pointer = null;
      wake();
    };
    el.addEventListener("pointermove", onMove, { passive: true });
    el.addEventListener("pointerleave", onLeave);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      ro?.disconnect();
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
    };
  }, []);
  return <canvas ref={canvas} className="ft-wordmark" aria-hidden="true" />;
}
