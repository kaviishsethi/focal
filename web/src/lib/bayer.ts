// Ordered (Bayer) dithering on a 2px pitch: the archival halftone behind the landing's eye and the dashboard's chart.
// Each 2px cell is inked when its tone beats the 4×4 matrix's threshold at that cell, so tone reads as dot density.

const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

export const PITCH = 2;

/** The threshold (0..1) a tone must beat to ink grid cell (col, row). */
export const threshold = (col: number, row: number) => (BAYER[row & 3]![col & 3]! + 0.5) / 16;

/** A 2D context for a canvas sized to its CSS box at the device's pixel ratio, or null where there's no canvas (jsdom). */
export function context2d(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D | null {
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return null;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return ctx;
}

/**
 * The skyline's ridge as a share of the height (0 bottom, 1 top) at `nx` (0..1) along `values`, read straight
 * between evenly spaced points. The series fills 14%..70% of the height, under the figures laid over the chart; a
 * flat series sits at a third.
 */
export function ridge(values: readonly number[], nx: number): number {
  if (values.length === 0) return 1 / 3;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  if (hi - lo < 1e-9) return 1 / 3;
  const at = Math.min(1, Math.max(0, nx)) * (values.length - 1);
  const i = Math.min(values.length - 2, Math.floor(at));
  const v = values.length === 1 ? values[0]! : values[i]! + (values[i + 1]! - values[i]!) * (at - i);
  return 0.14 + ((v - lo) / (hi - lo)) * 0.56;
}

/** The skyline: dense charcoal at the baseline, thinning to a misty single-dot edge at the ridge. */
export function drawSkyline(ctx: CanvasRenderingContext2D, width: number, height: number, values: readonly number[], ink: string) {
  const cols = Math.ceil(width / PITCH);
  const rows = Math.ceil(height / PITCH);
  ctx.fillStyle = ink;
  for (let c = 0; c < cols; c++) {
    const top = height - ridge(values, c / Math.max(1, cols - 1)) * height;
    for (let r = 0; r < rows; r++) {
      const y = r * PITCH;
      if (y < top) continue;
      const depth = (y - top) / Math.max(18, height - top);
      const density = Math.min(0.98, 0.12 + (y - top < 4 ? 0.14 : 0) + depth ** 0.95 * 0.86);
      if (density > threshold(c, r)) ctx.fillRect(c * PITCH, y, 1.5, 1.5);
    }
  }
}

/** The Tell: an almond eye in graphite with its crimson iris set just right of centre, and a brow shading above. */
export function drawEye(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const cx = width / 2;
  const cy = height / 2 + 4;
  for (let py = 0; py < height; py += PITCH) {
    for (let px = 0; px < width; px += PITCH) {
      const t = threshold(px / PITCH, py / PITCH);
      const nx = (px - cx) / 106;
      const ny = (py - cy) / 36;
      const upper = -0.56 + 0.44 * nx * nx;
      const lower = 0.94 - 0.9 * nx * nx;
      const dUpper = ny - upper;
      const dLower = lower - ny;
      const dTip = 1 - Math.abs(nx);

      const brow = Math.abs(ny - (upper - 0.32 - 0.08 * nx * nx));
      if (Math.abs(nx) < 0.88 && brow < 0.14 && (1 - brow / 0.14) * (1 - Math.abs(nx) / 0.95) * 0.42 > t) {
        dot(ctx, px, py, "#2A2C2A", 1.35);
        continue;
      }
      if (Math.abs(nx) > 1.08 || dUpper < -0.18 || dLower < -0.18 || dTip < -0.12) continue;

      const ix = (px - (cx + 16)) / 27;
      const iy = (py - (cy + 2)) / 27;
      const id = Math.hypot(ix, iy);
      if (dUpper >= 0 && dLower >= 0 && dTip >= 0 && id < 1.02) {
        if (Math.hypot((px - (cx + 7)) / 7, (py - (cy - 7)) / 7) < 0.95) continue; // the glint
        if (id < 0.4) {
          if (0.96 - id * 0.4 > t) dot(ctx, px, py, "#1B1D1C", 1.5);
        } else {
          const limbus = id > 0.84 ? 0.88 : 0.62 + 0.22 * Math.sin(Math.atan2(iy, ix) * 14);
          if (limbus > t) dot(ctx, px, py, id > 0.86 ? "#4B2222" : "#BA2C26", 1.4);
        }
        continue;
      }

      const taper = Math.max(0, 1 - nx * nx);
      const rimUpper = Math.exp(-((dUpper / 0.14) ** 2)) * taper;
      const rimLower = Math.exp(-((dLower / 0.16) ** 2)) * taper * 0.72;
      const corner = dUpper > 0 && dLower > 0 ? Math.min(1, Math.abs(nx)) ** 2.2 * 0.55 : 0;
      const shade = Math.max(rimUpper * 0.92, rimLower * 0.78, corner) + 0.04 * Math.sin(px * 0.37 + py * 0.23);
      if (shade > t) dot(ctx, px, py, "#222423", 1.4);
    }
  }
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, ink: string, size: number) {
  ctx.fillStyle = ink;
  ctx.fillRect(x, y, size, size);
}
