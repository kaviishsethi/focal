// focal's one graphic primitive is the dot (docs/brand/REBRAND_EXPLORATION.md §3.04): the phyllotaxis iris behind
// the mark and the landing hero, and the horizon of dot columns behind the dashboard's chart.

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5)); // 137.5°

export interface IrisDot {
  x: number;
  y: number;
  r: number;
  /** 0 at the clear ring around the pupil, 1 at the rim. */
  depth: number;
}

/** The iris's ground: a 100×100 box, the spiral out to radius 47, nothing inside 17 (the clear ring), a pupil of 11. */
export const IRIS = { size: 100, rim: 47, ring: 17, pupil: 11 } as const;

/**
 * `n` dots on a golden-angle spiral at radius 47·√((i + ½)/n), skipping the ones inside the clear ring. Dots grow
 * outward and taper at the rim, the same geometry as docs/brand/focal-mark.svg.
 */
export function irisDots(n: number): IrisDot[] {
  const c = IRIS.size / 2;
  const inner = IRIS.ring / IRIS.rim;
  const dots: IrisDot[] = [];
  for (let i = 0; i < n; i++) {
    const rn = Math.sqrt((i + 0.5) / n);
    if (rn < inner) continue;
    const a = i * GOLDEN_ANGLE;
    dots.push({
      x: c + rn * IRIS.rim * Math.cos(a),
      y: c + rn * IRIS.rim * Math.sin(a),
      r: Math.min(0.45 + 1.75 * rn, 0.66 + 9.2 * (1 - rn)),
      depth: (rn - inner) / (1 - inner),
    });
  }
  return dots;
}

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
 * The horizon's crest as a share of the height (0 bottom, 1 top) at `nx` (0..1) along `values`, read straight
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

/** The horizon's default column pitch, in CSS pixels. A narrow chart can ask for wider columns (`--pitch`). */
export const HORIZON_PITCH = 7;

/** The column nearest `nx` (0..1) along a horizon `width` wide: its index, its count and its x. */
export function horizonColumn(width: number, nx: number, pitch = HORIZON_PITCH): { index: number; cols: number; x: number } {
  const last = width - 10;
  const cols = Math.max(2, Math.floor((last - 2) / pitch) + 1);
  const index = Math.round(Math.min(1, Math.max(0, nx)) * (cols - 1));
  return { index, cols, x: last - (cols - 1 - index) * pitch };
}

/** How wide the soft leading edge of a horizon's sweep is, as a share of its width. */
const SWEEP_EDGE = 0.08;

/**
 * Evenly spaced columns of dots, like stars over a horizon: each column rises to the series at its x, its dots fading
 * toward the baseline in `ink`, its crest dot in `crest`, and a quiet ring around the latest point. A `focus` (0..1)
 * lifts the column there to full strength and rings its crest instead. `drawn` (0..1) draws the horizon in from the
 * left, its leading columns fading up as they arrive; 1 is the whole horizon.
 */
export function drawHorizon(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  values: readonly number[],
  ink: string,
  crest: string,
  focus: number | null = null,
  pitch = HORIZON_PITCH,
  drawn = 1,
) {
  const { cols } = horizonColumn(width, 0, pitch);
  const last = width - 10;
  // Wider columns get proportionally larger dots, so a compressed phone chart stays legible.
  const scale = pitch / HORIZON_PITCH;
  const lit = focus === null ? -1 : horizonColumn(width, focus, pitch).index;
  const ringed = lit >= 0 ? lit : cols - 1;
  const reach = Math.min(1, Math.max(0, drawn)) * (1 + SWEEP_EDGE);
  for (let c = 0; c < cols; c++) {
    const nx = c / (cols - 1);
    const shown = Math.min(1, (reach - nx) / SWEEP_EDGE);
    if (shown <= 0) break;
    const x = last - (cols - 1 - c) * pitch;
    // An arriving column settles up into place from a step below.
    const top = height - ridge(values, nx) * height + (1 - shown) * pitch;
    const on = c === lit;
    ctx.fillStyle = on ? crest : ink;
    for (let y = top + pitch; y < height - 1; y += pitch) {
      const fade = (1 - (y - top) / (height - top)) ** 1.4;
      ctx.globalAlpha = shown * (on ? 0.3 + 0.7 * fade : (lit >= 0 ? 0.04 : 0.06) + (lit >= 0 ? 0.36 : 0.5) * fade);
      ctx.beginPath();
      ctx.arc(x, y, 1.15 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = shown;
    ctx.fillStyle = crest;
    ctx.beginPath();
    ctx.arc(x, top, (on ? 2.2 : 1.6) * scale, 0, Math.PI * 2);
    ctx.fill();
    if (c === ringed) {
      ctx.strokeStyle = crest;
      ctx.globalAlpha = shown * (on ? 0.9 : 0.5);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x, top, on ? 6 : 4.5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}
