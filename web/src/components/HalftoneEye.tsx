import { useEffect, useRef } from "react";
import type { RefObject } from "react";

export interface HalftoneEyeProps {
  className?: string;
  /** Optional ref to the 40px chat contact avatar in Section 2 that the eye shrinks/morphs toward on scroll. */
  targetAvatarRef?: RefObject<HTMLElement | null>;
  /** Optional callback receiving normalized scroll morph progress [0..1]. */
  onScrollMorph?: (progress: number) => void;
}

/*
 * The Tell, drawn as a halftone: one dot per grid point, its radius set by how much of a
 * shape covers it. The eye is a cold, narrow glare with its outer corner on the left: a
 * heavy, nearly straight upper lid that slopes down toward the inner corner on the right
 * and presses across the top of the iris, a chiselled outer edge that stops at the corner
 * (no tail), a taut lower lid, and a concentric crimson iris (limbal ring, reticle ticks,
 * energy ring, round pupil) with one off-centre glint.
 *
 * Shapes live in "eye units". Every band is the gap between two splines y(u), so a column's
 * edges are sampled once per frame and each dot only compares its v against them.
 */

const TAU = Math.PI * 2;
const BONE = "#F3F0EA";
const DIM = "rgba(243,240,234,.4)";
const BASE = "rgba(243,240,234,.075)";
const HALO = "rgba(243,240,234,.11)";
const LIMBAL = "#8F1526";
const CRIMSON = "#D7263D";
const ENERGY = "#FF334E";
const GLOW = "rgba(215,38,61,0.14)";

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** Dot growth with a small overshoot: the ripple. */
function bloom(e: number): number {
  if (e <= 0) return 0;
  const t = Math.min(e / 0.42, 1);
  return 1 + 2.9 * (t - 1) ** 3 + 1.9 * (t - 1) ** 2;
}

/* ───────────── geometry ───────────── */

/** A spline knot; a third element of 1 makes it a hard corner (one-sided tangents). */
type Pt = readonly [number, number] | readonly [number, number, 1];
interface Spline {
  readonly xs: readonly number[];
  readonly ys: readonly number[];
  /** Tangent leaving each knot (to the right) and arriving at it (from the left). */
  readonly mr: readonly number[];
  readonly ml: readonly number[];
}
interface Sample {
  y: number;
  dy: number;
}

/** Cubic Hermite through the points, Catmull-Rom tangents except at corner knots. */
function spline(pts: readonly Pt[]): Spline {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const n = pts.length;
  const slope = (a: number, b: number) => (ys[b]! - ys[a]!) / (xs[b]! - xs[a]!);
  const mr: number[] = [], ml: number[] = [];
  for (let k = 0; k < n; k++) {
    const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1);
    if (pts[k]![2] === 1) {
      ml.push(slope(a, k === a ? b : k));
      mr.push(slope(k === b ? a : k, b));
    } else {
      const m = slope(a, b);
      ml.push(m);
      mr.push(m);
    }
  }
  return { xs, ys, mr, ml };
}

function sample(sp: Spline, u: number, out: Sample): boolean {
  const { xs, ys, mr, ml } = sp;
  const last = xs.length - 1;
  if (u < xs[0]! || u > xs[last]!) return false;
  let k = 0;
  while (k < last - 1 && u > xs[k + 1]!) k++;
  const x0 = xs[k]!;
  const h = xs[k + 1]! - x0;
  const t = (u - x0) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const y0 = ys[k]!;
  const y1 = ys[k + 1]!;
  const m0 = mr[k]! * h;
  const m1 = ml[k + 1]! * h;
  out.y = (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * m1;
  out.dy = ((6 * t2 - 6 * t) * y0 + (3 * t2 - 4 * t + 1) * m0 + (-6 * t2 + 6 * t) * y1 + (3 * t2 - 2 * t) * m1) / h;
  return true;
}

interface Band {
  readonly top: Spline;
  readonly bot: Spline;
}
const band = (top: readonly Pt[], bot: readonly Pt[]): Band => ({ top: spline(top), bot: spline(bot) });

const OUT_X = 170; // aperture corners, u: the outer corner (left) and the inner corner (right)
const IN_X = 772;

// Upper lid: a chisel-cut point just past the outer corner, heavy and nearly flat over the
// iris, sloping down to meet the lower lid at the inner corner, and stopping there.
const LID = band(
  [[146, 358, 1], [178, 347], [300, 352], [450, 370], [600, 402], [710, 446], [IN_X, 500, 1]],
  [[146, 358, 1], [OUT_X, 413, 1], [260, 413], [400, 423], [560, 446], [690, 476], [IN_X, 500, 1]],
);
// Lower lid: carries the chisel line down the outer edge to a hard corner, then runs taut
// to the inner corner.
const LOWER = band(
  [[OUT_X, 413, 1], [214, 503, 1], [320, 538], [470, 552], [620, 538], [IN_X, 500, 1]],
  [[OUT_X, 413, 1], [206, 514, 1], [320, 548], [470, 562], [620, 547], [IN_X, 500, 1]],
);
const BANDS = [LID, LOWER] as const;
const B_LID = 0;
const B_LOWER = 1;
const NB = BANDS.length;

const IRIS = { x: 452, y: 474, r: 100 };
/** Iris rings as fractions of its radius. */
const PUPIL = 0.3;
const RIM = 0.47; // energy ring: pupil edge → RIM
const LIMB = 0.83; // crimson body: RIM → LIMB; limbal ring: LIMB → 1
/** The glint (iris radii): centre, half length, half height. Off-centre, under the lid. */
const GLINTS = [
  { dx: -0.36, dy: -0.29, a: 0.15, b: 0.07 },
  { dx: 0.38, dy: 0.34, a: 0, b: 0.045 },
] as const;
const BOX = { u0: 109, u1: 809, v0: 320, v1: 600 };
/** The visible slit of the eye: what lands on the avatar's eye at the end of the scroll morph. */
const APERTURE = { cx: (OUT_X + IN_X) / 2, cy: 480, w: IN_X - OUT_X };
/** Where APERTURE lands on the brand avatar (bluff-avatar.svg draws this eye at 512 units). */
const AVATAR_EYE = { cx: 0.5165, cy: 0.535, w: 0.8264 };
const NARROW = 0.3; // how far the squint closes the aperture
const BLINK_AT = 2.4;
const BLINK_LEN = 1.25;
/** After this (seconds on screen) the idle wander has faded and nothing moves unless the viewer does. */
const SETTLE = 4;
/** Below this width the grid tightens and iris dots keep a gap, so the pupil never fills in. */
const NARROW_W = 420;
/** The pupil is never fewer than this many dot pitches in radius, nor the energy ring narrower. */
const PUPIL_MIN_PITCH = 2.5;
const RIM_MIN_PITCH = 1.6;
/** Eye units: below this the eased gaze counts as arrived. */
const REST = 0.02;

/** Signed distance (units) to the lid + aperture + lower lid silhouette; drives the halo. */
function silhouette(u: number, v: number, s1: Sample, s2: Sample): number {
  if (u < 146) return Math.hypot(u - 146, v - 358);
  if (u > IN_X) return Math.hypot(u - IN_X, v - 500);
  sample(LID.top, u, s1);
  const top = s1.y;
  const bot = sample(LOWER.bot, u, s2) ? s2.y : (sample(LID.bot, u, s2), s2.y);
  return Math.max(top - v, v - bot);
}

function blinkAmount(e: number): number {
  if (e < 0 || e > BLINK_LEN) return 0;
  if (e < 0.16) return easeOut(e / 0.16);
  if (e < 0.75) return 1;
  return 1 - easeInOut((e - 0.75) / 0.5);
}

/** In jsdom (Vitest) canvas is unimplemented and getContext logs an error; skip it there. */
function canvasSupported(): boolean {
  return typeof navigator === "undefined" || !/jsdom/i.test(navigator.userAgent);
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/* ───────────── component ───────────── */

export function HalftoneEye({ className, targetAvatarRef, onScrollMorph }: HalftoneEyeProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ targetAvatarRef, onScrollMorph });

  useEffect(() => {
    latest.current = { targetAvatarRef, onScrollMorph };
  });

  useEffect(() => {
    const wrap = wrapRef.current;
    const cv = canvasRef.current;
    if (!wrap || !cv || !canvasSupported()) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;

    const reduced = prefersReducedMotion();
    const base = document.createElement("canvas");
    const halo = document.createElement("canvas");
    const bctx = base.getContext("2d");
    const hctx = halo.getContext("2d");
    if (!bctx || !hctx) return;

    const s1: Sample = { y: 0, dy: 0 };
    const s2: Sample = { y: 0, dy: 0 };

    // layout
    let W = 0, H = 0, dpr = 1, P = 5.5, R = 2.31, s = 1, ox = 0, oy = 0, gx = 0, gy = 0;
    let i0 = 0, j0 = 0, cols = 0, rows = 0, spokes = 24;
    let colTop = new Float32Array(0), colBot = new Float32Array(0);
    let colCT = new Float32Array(0), colCB = new Float32Array(0);
    let haloR = new Float32Array(0);

    // motion. `clock` only advances on frames that run, so the intro waits while the eye is offscreen.
    let clock = 0, last = 0, raf = 0;
    let blinkAt = BLINK_AT;
    let px = 0, py = 0, tpx = 0, tpy = 0, pointerSeen = false;
    let visible = true; // until the observer reports
    let morph = 0, fixed = false, reported = -1, needsDraw = true;
    // Bounding rects, re-read only after a scroll, resize or layout change.
    let wr: DOMRect | null = null, tr: DOMRect | null = null, rectsDirty = true;

    const cov = (dpx: number) => clamp(0.5 - dpx / P, 0, 1);

    function layout() {
      const r = wrap!.getBoundingClientRect();
      W = Math.round(r.width);
      H = Math.round(r.height);
      if (W < 2 || H < 2) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      P = W < NARROW_W ? 3.75 : W < 640 ? 4.5 : 5.5;
      R = P * 0.42;
      rectsDirty = needsDraw = true;
      for (const c of [cv!, base, halo]) {
        c.width = Math.round(W * dpr);
        c.height = Math.round(H * dpr);
      }
      const bw = BOX.u1 - BOX.u0, bh = BOX.v1 - BOX.v0;
      s = Math.min((W * (W < 640 ? 0.98 : 0.7)) / bw, (H * 0.9) / bh);
      ox = W / 2 - ((BOX.u0 + BOX.u1) / 2) * s;
      oy = H / 2 - ((BOX.v0 + BOX.v1) / 2) * s;
      gx = (W % P) / 2 + P / 2;
      gy = (H % P) / 2 + P / 2;
      i0 = Math.floor((ox + BOX.u0 * s - gx) / P);
      j0 = Math.floor((oy + BOX.v0 * s - gy) / P);
      cols = Math.ceil((ox + BOX.u1 * s - gx) / P) - i0 + 1;
      rows = Math.ceil((oy + BOX.v1 * s - gy) / P) - j0 + 1;
      colTop = new Float32Array(cols * NB);
      colBot = new Float32Array(cols * NB);
      colCT = new Float32Array(cols * NB);
      colCB = new Float32Array(cols * NB);
      haloR = new Float32Array(cols * rows);
      // Spokes about three dots apart around the middle of the crimson body, a multiple of 4.
      const circ = TAU * ((RIM + LIMB) / 2) * IRIS.r * s;
      spokes = Math.max(8, Math.round(circ / (P * 3.2) / 4) * 4);

      const dotR = P * 0.09;
      const haloAt = (u: number, v: number) => {
        const d = silhouette(u, v, s1, s2) * s;
        return d > 2 ? P * (0.09 + 0.15 * Math.exp(-d / 40)) : P * 0.24;
      };
      // Static layers outside the eye box: the dot matrix, and a halftone falloff toward the eye.
      bctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      hctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      bctx!.clearRect(0, 0, W, H);
      hctx!.clearRect(0, 0, W, H);
      const pb = new Path2D(), ph = new Path2D();
      for (let j = 0, y = gy; y < H; j++, y += P) {
        for (let i = 0, x = gx; x < W; i++, x += P) {
          const ci = i - i0, rj = j - j0;
          if (ci >= 0 && ci < cols && rj >= 0 && rj < rows) {
            haloR[ci * rows + rj] = haloAt((x - ox) / s, (y - oy) / s);
            continue;
          }
          pb.moveTo(x + dotR, y);
          pb.arc(x, y, dotR, 0, TAU);
          const hr = haloAt((x - ox) / s, (y - oy) / s);
          if (hr > dotR * 1.06) {
            ph.moveTo(x + hr, y);
            ph.arc(x, y, hr, 0, TAU);
          }
        }
      }
      bctx!.fillStyle = BASE;
      bctx!.fill(pb);
      hctx!.fillStyle = HALO;
      hctx!.fill(ph);
    }

    /** Sample every band's edges once per column, with the squint applied. */
    function columns(blink: number) {
      for (let ci = 0; ci < cols; ci++) {
        const u = (gx + (i0 + ci) * P - ox) / s;
        for (let b = 0; b < NB; b++) {
          const k = ci * NB + b;
          const bd = BANDS[b]!;
          if (sample(bd.top, u, s1) && sample(bd.bot, u, s2)) {
            colTop[k] = s1.y;
            colBot[k] = s2.y;
            colCT[k] = 1 / Math.sqrt(1 + s1.dy * s1.dy);
            colCB[k] = 1 / Math.sqrt(1 + s2.dy * s2.dy);
          } else {
            colTop[k] = NaN;
            colBot[k] = NaN;
          }
        }
        if (blink <= 0) continue;
        const kl = ci * NB + B_LID, kd = ci * NB + B_LOWER;
        const open = colBot[kl]! < colTop[kd]! ? colTop[kd]! - colBot[kl]! : 0;
        const dl = blink * NARROW * open;
        const bump = u > OUT_X && u < IN_X ? Math.sin((Math.PI * (u - OUT_X)) / (IN_X - OUT_X)) : 0;
        colBot[kl] = colBot[kl]! + dl;
        colTop[kl] = colTop[kl]! + dl * 0.5;
        colTop[kd] = colTop[kd]! - blink * 8 * bump;
        colBot[kd] = colBot[kd]! - blink * 8 * bump;
      }
    }

    /** One pass over the eye box; every grid point gets exactly one dot (or stays void). */
    function drawEye(t: number, blink: number, bgA: number, detailA: number) {
      columns(blink);
      const c = ctx!;
      const bone = new Path2D(), dim = new Path2D(), bg = new Path2D(), hl = new Path2D();
      const limbal = new Path2D(), crimson = new Path2D(), energy = new Path2D();
      const icx = IRIS.x + px, icy = IRIS.y + py, ir = IRIS.r;
      // On a small eye the pupil and energy ring keep a floor in dot pitches, so the dark core
      // stays a clean disc instead of melting into the crimson.
      const irPx = ir * s;
      const pupil = Math.max(PUPIL, (PUPIL_MIN_PITCH * P) / irPx) * (1 - 0.14 * blink);
      const rim = Math.min(LIMB - 0.1, Math.max(RIM, pupil + (RIM_MIN_PITCH * P) / irPx));
      // Iris dots leave a visible gap on narrow widths; touching dots read as a solid block.
      const irisMax = P * (W < NARROW_W ? 0.41 : 0.48);
      // Hairline details never thinner than about half a dot; the glint at least a full row.
      const minHalf = (P * 0.55) / s;
      const tickHalf = Math.max(0.03 * ir, minHalf);
      const glintHalf = (P * 0.7) / s;
      const glints = GLINTS.map((g) => ({
        x: icx + g.dx * ir, y: icy + g.dy * ir, a: g.a * ir, b: Math.max(g.b * ir, glintHalf),
      }));
      const halfW = APERTURE.w / 2;
      const dot = (p: Path2D, x: number, y: number, r: number) => {
        p.moveTo(x + r, y);
        p.arc(x, y, r, 0, TAU);
      };

      // The ember behind the iris.
      if (t > 0.15) {
        // Squashed to the aperture's height so it lights the sclera, not the lid.
        const gr = ir * s * 1.35;
        const glow = c.createRadialGradient(0, 0, 0, 0, 0, gr);
        glow.addColorStop(0, GLOW);
        glow.addColorStop(0.6, "rgba(215,38,61,0.07)");
        glow.addColorStop(1, "rgba(215,38,61,0)");
        c.save();
        c.translate(ox + icx * s, oy + (icy + 0.12 * ir) * s);
        c.scale(1, 0.62);
        c.globalAlpha = smooth(0.15, 0.9, t);
        c.fillStyle = glow;
        c.fillRect(-gr, -gr, gr * 2, gr * 2);
        c.restore();
      }

      for (let ci = 0; ci < cols; ci++) {
        const x = gx + (i0 + ci) * P;
        const u = (x - ox) / s;
        const kb = ci * NB;
        const lt = colTop[kb + B_LID]!, lb = colBot[kb + B_LID]!;
        const dt = colTop[kb + B_LOWER]!, db = colBot[kb + B_LOWER]!;
        const inAperture = u > OUT_X && u < IN_X && lb < dt;
        // Smoke toward both corners of the sclera.
        const corner = 1 - 0.7 * smooth(0.4, 1, Math.abs(u - APERTURE.cx) / halfW);
        for (let rj = 0; rj < rows; rj++) {
          const y = gy + (j0 + rj) * P;
          const v = (y - oy) / s;

          // Lids: full tone at the lash line, the upper lid's weight thinning toward its top edge.
          let cLid = 0, lidTone = 1, cLow = 0;
          if (lt === lt) {
            cLid = cov(Math.max((lt - v) * colCT[kb + B_LID]!, (v - lb) * colCB[kb + B_LID]!) * s);
            if (cLid > 0) lidTone = 0.38 + 0.62 * smooth(0, 0.7, (v - lt) / Math.max(1, lb - lt));
          }
          if (dt === dt) cLow = cov(Math.max((dt - v) * colCT[kb + B_LOWER]!, (v - db) * colCB[kb + B_LOWER]!) * s);

          // Aperture: sclera, iris rings, pupil, glint.
          let cA = 0, cIris = 0, cBar = 0, cScl = 0, dLid = 0, dI = 0;
          if (inAperture) {
            dLid = (v - lb) * colCB[kb + B_LID]!;
            cA = cov(Math.max(-dLid, (v - dt) * colCT[kb + B_LOWER]!) * s);
            if (cA > 0) {
              dI = Math.hypot(u - icx, v - icy);
              const cI = cov((dI - ir) * s);
              const cP = cov((dI - pupil * ir) * s);
              let gb = 0;
              for (const g of glints) {
                const qx = Math.max(Math.abs(u - g.x) - g.a, 0);
                const gc = cov((Math.hypot(qx, v - g.y) - g.b) * s);
                if (gc > gb) gb = gc;
              }
              cIris = Math.min(cA, cI, 1 - cP, 1 - gb);
              cBar = Math.min(cA, cI, 1 - cP, gb);
              cScl = Math.min(cA, 1 - cI);
            }
          }

          const dR = Math.hypot(u - IRIS.x, v - IRIS.y);
          const gIris = bloom(t - 0.15 - dR * 0.0014);
          const gBone = bloom(t - 0.5 - dR * 0.0022);
          const cLine = Math.max(cLid * lidTone, cLow);
          const m = Math.max(cLine, cIris, cBar, cScl);

          if (m > 0.02) {
            if (m === cIris) {
              const rho = dI / ir;
              const ang = Math.atan2(v - icy, u - icx);
              const shade = 0.55 + 0.45 * smooth(0, 24, dLid); // the lid's shadow on the iris
              let tone: number, path: Path2D;
              if (rho < rim) {
                // Energy ring, a touch dimmer right at the pupil so the core stays a clean disc.
                tone = 0.82 + 0.18 * smooth(pupil, pupil + 0.08, rho);
                path = energy;
              } else if (rho < LIMB) {
                // Crimson body with radial spokes and a thin dark groove after the energy ring.
                const spoke = 0.74 + 0.26 * Math.cos(ang * spokes) ** 2;
                const groove = 1 - 0.55 * Math.exp(-(((rho - rim - 0.04) / 0.03) ** 2));
                tone = spoke * groove;
                path = crimson;
              } else {
                // Limbal ring, cut by reticle ticks every 30°.
                const a12 = ang - Math.round(ang / (TAU / 12)) * (TAU / 12);
                const tick = cov((Math.abs(Math.sin(a12)) * dI - tickHalf) * s);
                if (tick > 0.5 && rho < 0.97) {
                  tone = tick;
                  path = energy;
                } else {
                  tone = 1;
                  path = limbal;
                }
              }
              const r = Math.min(irisMax, R * 1.12 * Math.sqrt(cIris * tone * shade)) * gIris;
              if (r >= 0.3) dot(path, x, y, r);
            } else if (m === cBar) {
              const r = Math.min(irisMax, R * 1.1 * Math.sqrt(cBar)) * gIris;
              if (r >= 0.3) dot(bone, x, y, r);
            } else if (m === cScl) {
              const dLow = (dt - v) * colCT[kb + B_LOWER]!;
              const frame = 0.55 + 0.45 * Math.exp(-Math.max(0, dI - ir) / 34);
              const tone = 0.52 * (0.18 + 0.82 * smooth(0, 36, dLid)) * (0.35 + 0.65 * smooth(0, 14, dLow)) * corner * frame;
              const r = R * Math.sqrt(cScl * tone) * gBone;
              if (r >= 0.3) dot(bone, x, y, r);
            } else {
              const r = R * Math.sqrt(cLine) * gBone;
              if (r >= 0.3) dot(bone, x, y, r);
            }
            if (m > 0.25) continue;
          }
          if (cA > 0) continue; // inside the aperture: pure black

          // Soft shadow dots just under the lower lid.
          if (db === db && u > 230 && u < 740) {
            const below = (v - db) * colCB[kb + B_LOWER]!;
            if (below > 0 && below < 16) {
              const r = R * Math.sqrt(0.3 * (1 - below / 16) ** 2) * gBone * detailA;
              if (r >= 0.3) {
                dot(dim, x, y, r);
                continue;
              }
            }
          }
          if (bgA > 0) {
            dot(bg, x, y, P * 0.09);
            const hr = haloR[ci * rows + rj]!;
            if (hr > P * 0.095) dot(hl, x, y, hr);
          }
        }
      }

      if (bgA > 0) {
        c.globalAlpha = bgA;
        c.fillStyle = BASE;
        c.fill(bg);
        c.fillStyle = HALO;
        c.fill(hl);
      }
      c.globalAlpha = detailA;
      c.fillStyle = DIM;
      c.fill(dim);
      c.globalAlpha = 1;
      c.fillStyle = BONE;
      c.fill(bone);
      c.fillStyle = LIMBAL;
      c.fill(limbal);
      c.fillStyle = CRIMSON;
      c.fill(crimson);
      c.fillStyle = ENERGY;
      c.fill(energy);
    }

    function render(t: number, blink: number) {
      if (W < 2 || H < 2) return;
      const c = ctx!;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, cv!.width, cv!.height);
      const bgA = 1 - smooth(0, 0.2, morph);
      const detailA = 1 - smooth(0.04, 0.4, morph);
      if (bgA > 0) {
        c.globalAlpha = bgA;
        c.drawImage(base, 0, 0);
        const ha = bgA * (reduced ? 1 : smooth(0.6, 1.9, t));
        if (ha > 0) {
          c.globalAlpha = ha;
          c.drawImage(halo, 0, 0);
        }
        c.globalAlpha = 1;
      }
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawEye(t, blink, bgA * (reduced ? 1 : smooth(0.6, 1.9, t)), detailA);
    }

    function readRects() {
      if (!rectsDirty && wr) return;
      wr = wrap!.getBoundingClientRect();
      const target = latest.current.targetAvatarRef?.current;
      tr = target && !reduced ? target.getBoundingClientRect() : null;
      rectsDirty = false;
    }

    /** Scroll progress from the hero toward the chat avatar; moves the canvas onto it. */
    function updateMorph() {
      readRects();
      let p = 0;
      if (tr) {
        const sy = window.scrollY;
        const startY = Math.max(24, wr!.top + sy - window.innerHeight * 0.3);
        const endY = Math.max(startY + 240, tr.top + sy + tr.height / 2 - window.innerHeight * 0.52);
        p = clamp((sy - startY) / (endY - startY), 0, 1);
      }
      if (p !== reported) {
        reported = p;
        latest.current.onScrollMorph?.(p);
      }
      morph = p;
      const st = cv!.style;
      if (p <= 0 || p >= 1 || !tr) {
        if (fixed) {
          fixed = false;
          st.position = st.left = st.top = st.transform = st.transformOrigin = st.zIndex = st.pointerEvents = "";
          st.width = st.height = "100%";
          st.opacity = "";
        }
        st.visibility = p >= 1 ? "hidden" : "";
        return;
      }
      const e = easeInOut(p);
      const srcW = APERTURE.w * s;
      const dstW = tr.width * AVATAR_EYE.w;
      const sc = Math.exp(Math.log(dstW / srcW) * e);
      const cx = lerp(wr!.left + ox + APERTURE.cx * s, tr.left + tr.width * AVATAR_EYE.cx, e);
      const cy = lerp(wr!.top + oy + APERTURE.cy * s, tr.top + tr.height * AVATAR_EYE.cy, e);
      if (!fixed) {
        fixed = true;
        st.position = "fixed";
        st.left = st.top = "0";
        st.width = `${W}px`;
        st.height = `${H}px`;
        st.transformOrigin = "0 0";
        st.zIndex = "40";
        st.pointerEvents = "none";
      }
      st.visibility = "";
      st.transform = `translate3d(${cx - (ox + APERTURE.cx * s) * sc}px,${cy - (oy + APERTURE.cy * s) * sc}px,0) scale(${sc})`;
      st.opacity = p < 0.92 ? "" : String(1 - (p - 0.92) / 0.08);
    }

    /**
     * One frame, scheduled only while something moves: the intro and squint, an eased gaze or
     * a click-squint still travelling, or a scroll. Settled and idle, it schedules nothing until
     * the next pointermove, click, scroll or resize wakes it (WCAG 2.2.2: motion stops by itself).
     */
    function frame(now: number) {
      raf = 0;
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now;
      clock += dt;
      const t = clock;
      const before = morph;
      updateMorph();
      if (!pointerSeen) {
        // The idle wander fades out on its way to SETTLE, leaving the gaze centred.
        const wander = 1 - smooth(SETTLE - 1.4, SETTLE, t);
        tpx = 10 * Math.sin(t * 0.4) * wander;
        tpy = 2.5 * Math.sin(t * 0.29) * wander;
      }
      const tx = morph > 0 ? 0 : tpx, ty = morph > 0 ? 0 : tpy;
      const k = 1 - Math.exp(-dt * 5);
      px += (tx - px) * k;
      py += (ty - py) * k;
      const busy = t < SETTLE || t - blinkAt < BLINK_LEN || Math.abs(tx - px) > REST || Math.abs(ty - py) > REST;
      const onScreen = visible || (morph > 0 && morph < 1);
      if (onScreen && morph < 1 && (busy || needsDraw || morph !== before)) {
        render(t, morph > 0 ? 0 : blinkAmount(t - blinkAt));
        needsDraw = false;
      }
      if (onScreen && busy) raf = requestAnimationFrame(frame);
      else last = 0;
    }

    function wake() {
      if (!raf) raf = requestAnimationFrame(frame);
    }

    const onPointer = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || !visible || W < 2) return;
      pointerSeen = true;
      readRects();
      const cx = wr!.left + ox + IRIS.x * s, cy = wr!.top + oy + IRIS.y * s;
      const nx = clamp((e.clientX - cx) / (W * 0.5), -1, 1);
      const ny = clamp((e.clientY - cy) / (H * 0.6), -1, 1);
      tpx = nx * 34;
      tpy = ny * 7;
      wake();
    };
    const onClick = () => {
      if (clock - blinkAt > BLINK_LEN) blinkAt = clock;
      wake();
    };
    const onScrollOrResize = () => {
      rectsDirty = true;
      wake();
    };

    layout();
    const ro = typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          if (fixed) return; // the morph pins the canvas; its frame keeps the layout
          layout();
          if (reduced) render(99, 0);
          else wake();
        })
      : null;
    ro?.observe(wrap);

    const io = !reduced && typeof IntersectionObserver === "function"
      ? new IntersectionObserver(
          (es) => {
            visible = Boolean(es[0]?.isIntersecting);
            if (visible) {
              needsDraw = true;
              wake();
            }
          },
          { rootMargin: "120px" },
        )
      : null;
    io?.observe(wrap);

    if (reduced) {
      render(99, 0);
    } else {
      window.addEventListener("pointermove", onPointer, { passive: true });
      window.addEventListener("scroll", onScrollOrResize, { passive: true });
      window.addEventListener("resize", onScrollOrResize);
      wrap.addEventListener("click", onClick);
      wake();
    }

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      io?.disconnect();
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("scroll", onScrollOrResize);
      window.removeEventListener("resize", onScrollOrResize);
      wrap.removeEventListener("click", onClick);
      const st = cv.style;
      st.position = st.left = st.top = st.transform = st.transformOrigin = st.zIndex = st.pointerEvents = "";
      st.opacity = st.visibility = "";
      st.width = st.height = "100%";
    };
  }, []);

  return (
    <div ref={wrapRef} className={className}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label="bluff's eye: a narrow, cold glare with a crimson ringed iris under a heavy, straight lid"
        style={{ display: "block", width: "100%", height: "100%" }}
      />
    </div>
  );
}
