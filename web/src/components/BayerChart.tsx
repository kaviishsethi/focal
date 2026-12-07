// A full-bleed skyline of `values` in 2px Bayer halftone, redrawn when its box changes width. The words for it are
// the caller's (`label`): the canvas is one image to a screen reader.
import { useLayoutEffect, useRef } from "react";
import { context2d, drawSkyline } from "../lib/bayer.ts";
import "./bayer.css";

export function BayerChart({ values, label, className }: { values: readonly number[]; label: string; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const key = values.join(",");

  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const draw = () => {
      const { width, height } = el.getBoundingClientRect();
      if (!(width > 0 && height > 0)) return;
      const ctx = context2d(el, width, height);
      if (ctx) drawSkyline(ctx, width, height, values, getComputedStyle(el).color || "#1E2223");
    };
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
  }, [key]);

  return <canvas ref={canvas} className={`bayer-chart${className ? ` ${className}` : ""}`} role="img" aria-label={label} />;
}
