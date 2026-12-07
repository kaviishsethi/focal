// A full-bleed horizon of dot columns for `values`, redrawn when its box changes width. The crest takes the element's
// `color` (sage, or clay on a loss); the columns take --ink. `focus` (0..1 along the series) lifts one column, for a
// hover readout or a callout. A `--pitch` custom property on the element sets the column spacing (7px by default).
// `sweep` draws it in from the left once: held back while "wait", swept over 750ms on "go", whole otherwise.
// The words for it are the caller's (`label`): the canvas is one image to a screen reader.
import { useEffect, useLayoutEffect, useRef } from "react";
import { context2d, drawHorizon, HORIZON_PITCH } from "../lib/dots.ts";
import type { Reveal } from "../lib/motion.ts";
import "./dots.css";

const SWEEP_MS = 750;
/** Exponential ease-out: the columns arrive fast and settle. */
const easeOut = (t: number) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t));

export function HorizonChart({
  values,
  label,
  className,
  focus = null,
  sweep = "still",
}: {
  values: readonly number[];
  label: string;
  className?: string;
  focus?: number | null;
  sweep?: Reveal;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawn = useRef(1);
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
      drawHorizon(ctx, width, height, values, style.getPropertyValue("--ink").trim() || "#ECE9E1", style.color || "#8DC6A0", focus, pitch, drawn.current);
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
  }, [key, focus]);

  useEffect(() => {
    if (sweep !== "go" || swept.current) return;
    swept.current = true;
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      drawn.current = 0.12 + 0.88 * easeOut((now - start) / SWEEP_MS);
      paint.current();
      if (now - start < SWEEP_MS) frame = requestAnimationFrame(tick);
      else {
        drawn.current = 1;
        paint.current();
      }
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      drawn.current = 1;
      paint.current();
    };
  }, [sweep]);

  return <canvas ref={canvas} className={`horizon${className ? ` ${className}` : ""}`} role="img" aria-label={label} />;
}
