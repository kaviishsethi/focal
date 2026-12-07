// A full-bleed horizon of dot columns for `values`, redrawn when its box changes width. The crest takes the element's
// `color` (sage, or clay on a loss); the columns take --ink. `focus` (0..1 along the series) lifts one column, for a
// hover readout or a callout. A `--pitch` custom property on the element sets the column spacing (7px by default).
// `sweep` draws it in from the left once: held back while "wait", swept over 750ms on "go", whole otherwise. A chart
// that mounts on "go" opens held back, so it never shows whole for a frame before the sweep.
// `trace` lays a luminous spline over the crests with a fade beneath it, for the dashboard's equity chart; the
// columns stay as its texture (a `--ink` set on the element dims them).
// The words for it are the caller's (`label`): the canvas is one image to a screen reader.
import { useEffect, useLayoutEffect, useRef } from "react";
import { context2d, drawHorizon, HORIZON_PITCH, horizonColumn, ridge } from "../lib/dots.ts";
import type { Reveal } from "../lib/motion.ts";
import { useTheme } from "../lib/theme.ts";
import "./dots.css";

const SWEEP_MS = 750;
/** How much of the horizon shows before its sweep. */
const HELD = 0.12;
/** Exponential ease-out: the columns arrive fast and settle. */
const easeOut = (t: number) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t));

export function HorizonChart({
  values,
  label,
  className,
  focus = null,
  sweep = "still",
  trace = false,
}: {
  values: readonly number[];
  label: string;
  className?: string;
  focus?: number | null;
  sweep?: Reveal;
  trace?: boolean;
}) {
  const theme = useTheme();
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawn = useRef(sweep === "still" ? 1 : HELD);
  const swept = useRef(false);
  const paint = useRef<() => void>(() => {});
  const key = values.join(",");

  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const draw = () => {
      const { width, height } = el.getBoundingClientRect();
      if (!(width > 0 && height > 0)) return;
      const ctx = context2d(el, width, height);
      if (!ctx) return;
      const style = getComputedStyle(el);
      const pitch = parseFloat(style.getPropertyValue("--pitch")) || HORIZON_PITCH;
      const crest = style.color || "#8DC6A0";
      drawHorizon(ctx, width, height, values, style.getPropertyValue("--ink").trim() || "#ECE9E1", crest, focus, pitch, drawn.current);
      if (trace) drawTrace(ctx, width, height, values, crest, focus, pitch, drawn.current);
    };
    paint.current = draw;
    draw();
    if (typeof ResizeObserver === "undefined") return;
    let lastWidth = el.getBoundingClientRect().width;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      if (Math.abs(width - lastWidth) < 1) return;
      lastWidth = width;
      draw();
    });
    observer.observe(el);
    return () => observer.disconnect();
    // `key` stands for `values`' contents
  }, [key, focus, trace, theme]);

  useEffect(() => {
    if (sweep !== "go" || swept.current) return;
    swept.current = true;
    let frame = 0;
    let done = false;
    const start = performance.now();
    drawn.current = HELD;
    paint.current();
    const tick = (now: number) => {
      drawn.current = HELD + (1 - HELD) * easeOut((now - start) / SWEEP_MS);
      paint.current();
      if (now - start < SWEEP_MS) frame = requestAnimationFrame(tick);
      else {
        done = true;
        drawn.current = 1;
        paint.current();
      }
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      // Cut short (a remount in development, or the sweep withdrawn), it stands whole and may sweep again.
      if (!done) swept.current = false;
      drawn.current = 1;
      paint.current();
    };
  }, [sweep]);

  return <canvas ref={canvas} className={`horizon${className ? ` ${className}` : ""}`} role="img" aria-label={label} />;
}

/** "rgb(127, 224, 160)" or "#7fe0a0" at `alpha`; the colour itself when it reads as neither. */
function withAlpha(color: string, alpha: number): string {
  const rgb = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha})`;
  const hex = color.trim().match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  return color;
}

/**
 * The crest as one smooth line (midpoint quadratics through the column tops, so it never leaves them), a fade under
 * it to the floor, and a lit dot at `focus` or the latest point. Drawn as far as the sweep has reached.
 */
function drawTrace(ctx: CanvasRenderingContext2D, width: number, height: number, values: readonly number[], crest: string, focus: number | null, pitch: number, drawn: number) {
  const { cols } = horizonColumn(width, 0, pitch);
  const last = width - 10;
  const reach = Math.max(2, Math.ceil(Math.min(1, Math.max(0, drawn)) * cols));
  const pts: [number, number][] = [];
  for (let c = 0; c < Math.min(cols, reach); c++) pts.push([last - (cols - 1 - c) * pitch, height - ridge(values, c / (cols - 1)) * height]);
  if (pts.length < 2) return;
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const [x, y] = pts[i]!;
      const [nx, ny] = pts[i + 1]!;
      ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
    }
    ctx.lineTo(pts.at(-1)![0], pts.at(-1)![1]);
  };
  const top = Math.min(...pts.map((p) => p[1]));
  const fade = ctx.createLinearGradient(0, top, 0, height);
  fade.addColorStop(0, withAlpha(crest, 0.2));
  fade.addColorStop(0.55, withAlpha(crest, 0.06));
  fade.addColorStop(1, withAlpha(crest, 0));
  path();
  ctx.lineTo(pts.at(-1)![0], height);
  ctx.lineTo(pts[0]![0], height);
  ctx.closePath();
  ctx.fillStyle = fade;
  ctx.fill();

  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = crest;
  ctx.shadowColor = withAlpha(crest, 0.55);
  ctx.shadowBlur = 12;
  ctx.lineWidth = 2.25;
  path();
  ctx.stroke();
  ctx.restore();

  const at = focus === null ? pts.length - 1 : Math.min(pts.length - 1, horizonColumn(width, focus, pitch).index);
  const [x, y] = pts[at]!;
  ctx.fillStyle = withAlpha(crest, 0.18);
  ctx.beginPath();
  ctx.arc(x, y, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = crest;
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, Math.PI * 2);
  ctx.fill();
}
