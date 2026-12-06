import { useEffect, useRef, type RefObject } from "react";

export type IrisView = "hero" | "push" | "chat";

interface IrisScene {
  opening: RefObject<HTMLDivElement | null>;
  stage: RefObject<HTMLDivElement | null>;
  eyeSpace: RefObject<HTMLDivElement | null>;
  heroQuote: RefObject<HTMLParagraphElement | null>;
  chatQuote: RefObject<HTMLParagraphElement | null>;
  onView: (view: IrisView) => void;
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
/** Bounds of the eye opening, used to shade the white toward both corners. */
const APERTURE = { cx: (OUT_X + IN_X) / 2, cy: 480, w: IN_X - OUT_X };
const NARROW = 0.78; // how far the squint closes the aperture: 1 meets the lower lid, which reads as a slab
const BLINK_AT = 2.4;
const BLINK_LEN = 1.25;
/** Seconds between idle blinks while the hero eye is on screen and the page is unscrolled. */
const BLINK_EVERY = [6, 9] as const;
/** The eye fades in over this window (seconds on screen), so the first blink reads as it waking. */
const RISE = [0.3, 1.7] as const;
/** After this (seconds on screen) the idle wander has faded and nothing moves unless the viewer does. */
const SETTLE = 4;
/** Below this width the grid tightens and iris dots keep a gap, so the pupil never fills in. */
const NARROW_W = 420;
/** The pupil is never fewer than this many dot pitches in radius, nor the energy ring narrower. */
const PUPIL_MIN_PITCH = 2.5;
const RIM_MIN_PITCH = 1.6;
/** Eye units: below this the eased gaze counts as arrived. */
const REST = 0.02;

function blinkAmount(e: number): number {
  if (e < 0 || e > BLINK_LEN) return 0;
  if (e < 0.16) return easeOut(e / 0.16);
  if (e < 0.75) return 1;
  return 1 - easeInOut((e - 0.75) / 0.5);
}


/** Read layout coordinates without the camera's CSS transforms. */
function centerIn(element: HTMLElement, stage: HTMLElement) {
  let x = element.offsetWidth / 2;
  let y = element.offsetHeight / 2;
  for (let node: HTMLElement | null = element; node && node !== stage; node = node.offsetParent as HTMLElement | null) {
    x += node.offsetLeft;
    y += node.offsetTop;
  }
  return { x, y };
}

export function HalftoneEye({ className, scene }: { className?: string; scene?: IrisScene }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const cv = canvasRef.current;
    if (!wrap || !cv || /jsdom/i.test(navigator.userAgent)) return;
    const context = cv.getContext("2d");
    if (!context) return;
    const ctx: CanvasRenderingContext2D = context;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const stage = scene?.stage.current;
    const opening = scene?.opening.current;
    const s1: Sample = { y: 0, dy: 0 };
    const s2: Sample = { y: 0, dy: 0 };
    let W = 0, H = 0, dpr = 1, P = 5.5, R = 2.31, s = 1, ox = 0, oy = 0, gx = 0, gy = 0;
    let i0 = 0, j0 = 0, cols = 0, rows = 0, spokes = 24;
    let colTop = new Float32Array(0), colBot = new Float32Array(0);
    let colCT = new Float32Array(0), colCB = new Float32Array(0);
    let eyeHeight = 0, start = 0, travel = 0;
    let field = new Path2D();
    let quote = { x: 0, y: 0 }, target = { x: 0, y: 0 };
    let clock = 0, last = 0, raf = 0, blinkAt = BLINK_AT;
    let px = 0, py = 0, tpx = 0, tpy = 0, pointerSeen = false;
    let visible = true, needsDraw = true;
    let previous = -1;
    let view: IrisView = "hero";
    const cov = (dpx: number) => clamp(0.5 - dpx / P, 0, 1);

    function measure() {
      W = wrap!.clientWidth;
      H = wrap!.clientHeight;
      if (W < 2 || H < 2) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv!.width = Math.round(W * dpr);
      cv!.height = Math.round(H * dpr);
      const samples = (Math.ceil(W / 3.75) + 4) * NB;
      colTop = new Float32Array(samples);
      colBot = new Float32Array(samples);
      colCT = new Float32Array(samples);
      colCB = new Float32Array(samples);
      eyeHeight = scene?.eyeSpace.current?.offsetHeight || H;
      field = new Path2D();
      const pitch = W < NARROW_W ? 5.5 : 7;
      for (let y = pitch / 2; y < H; y += pitch) {
        for (let x = pitch / 2; x < W; x += pitch) {
          field.moveTo(x + 0.65, y);
          field.arc(x, y, 0.65, 0, TAU);
        }
      }
      if (opening && stage) {
        start = opening.getBoundingClientRect().top + window.scrollY;
        travel = opening.offsetHeight - stage.offsetHeight;
        if (scene?.heroQuote.current) quote = centerIn(scene.heroQuote.current, stage);
        if (scene?.chatQuote.current) target = centerIn(scene.chatQuote.current, stage);
      }
      needsDraw = true;
      wake();
    }

    function project(zoom: number, blink: number) {
      const initial = Math.min(W * (W < 640 ? 0.98 : 0.78) / (BOX.u1 - BOX.u0), eyeHeight * 0.9 / (BOX.v1 - BOX.v0));
      const restY = eyeHeight / 2 + initial * (IRIS.y - (BOX.v0 + BOX.v1) / 2);
      const cx = W / 2;
      const cy = lerp(restY, target.y || H / 2, smooth(0, 0.72, zoom));
      const maxRadius = Math.hypot(W / 2, Math.max(cy, H - cy));
      const ratio = maxRadius * 1.19 / (IRIS.r * PUPIL * initial);
      const scale = ratio ** zoom;
      s = initial * scale;
      ox = cx - IRIS.x * s - zoom * px * s;
      oy = cy - IRIS.y * s - zoom * py * s;
      P = lerp(W < NARROW_W ? 3.75 : 5.5, W < NARROW_W ? 6.3 : 8.6, zoom);
      R = P * 0.42;
      gx = (W % P) / 2 + P / 2;
      gy = (H % P) / 2 + P / 2;
      i0 = Math.max(-1, Math.floor((ox + BOX.u0 * s - gx) / P));
      j0 = Math.max(-1, Math.floor((oy + BOX.v0 * s - gy) / P));
      cols = Math.min(Math.ceil(W / P), Math.ceil((ox + BOX.u1 * s - gx) / P)) - i0 + 1;
      rows = Math.min(Math.ceil(H / P), Math.ceil((oy + BOX.v1 * s - gy) / P)) - j0 + 1;
      const circumference = TAU * ((RIM + LIMB) / 2) * IRIS.r * initial;
      spokes = Math.max(8, Math.round(circumference / (P * 3.2) / 4) * 4);
      const pupil = Math.max(PUPIL * IRIS.r * s, PUPIL_MIN_PITCH * P) * (1 - 0.14 * blink);
      return { cx: ox + (IRIS.x + px) * s, cy: oy + (IRIS.y + py) * s, pupil, camZ: 1 - 1 / scale, endZ: 1 - 1 / ratio };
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
        const bump = u > OUT_X && u < IN_X ? Math.sin((Math.PI * (u - OUT_X)) / (IN_X - OUT_X)) : 0;
        const dl = blink * NARROW * Math.max(0, open - 8 * bump);
        colBot[kl] = colBot[kl]! + dl;
        colTop[kl] = colTop[kl]! + dl * 0.5;
        colTop[kd] = colTop[kd]! - blink * 8 * bump;
        colBot[kd] = colBot[kd]! - blink * 8 * bump;
      }
    }

    /** One pass over the eye box; every grid point gets exactly one dot (or stays void). */
    function drawEye(t: number, blink: number, detailA: number) {
      columns(blink);
      const c = ctx;
      const bone = new Path2D(), dim = new Path2D();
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
        }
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


    // Neon’s two recessed rings follow the same Z axis as the iris and the chat.
    function drawApertureOptical(t: number, zoom: number, cx: number, cy: number, pupilPx: number, camZ: number, holeOpen: number) {
      const ringA = smooth(3.45, 3.88, t) * (1 - smooth(4.78, 5.16, t));
      if (ringA <= 0.005 || pupilPx < 10) return;

      ctx.save();

      // 1. Interior lens-barrel bevel vignette right along the pupil cutout rim
      const bevelA = holeOpen * (1 - smooth(0.68, 0.94, zoom));
      if (bevelA > 0.01 && pupilPx > 14) {
        const inner = Math.max(0, pupilPx * 0.62);
        const bevel = ctx.createRadialGradient(cx, cy, inner, cx, cy, pupilPx + 1.5);
        bevel.addColorStop(0, "rgba(11,12,14,0)");
        bevel.addColorStop(0.72, "rgba(18,8,12," + (0.28 * bevelA).toFixed(3) + ")");
        bevel.addColorStop(0.95, "rgba(11,12,14," + (0.78 * bevelA).toFixed(3) + ")");
        bevel.addColorStop(1, "rgba(11,12,14,0)");
        ctx.fillStyle = bevel;
        ctx.beginPath();
        ctx.arc(cx, cy, pupilPx + 1.5, 0, TAU);
        ctx.fill();
      }

      // 2. Two-tier depth-lagged concentric halftone barrel rings (coupled to exact camZ)
      const turn = zoom * (Math.PI / 12); // locks 15 deg (half a reticle step)
      const echoFade = ringA * smooth(0.06, 0.22, zoom) * (1 - smooth(0.56, 0.84, zoom));
      if (echoFade > 0.01) {
        const tiers = [
          { z: 1.064, count: 36, dotScale: 0.0185, alphaMain: 0.46, alphaHot: 0.74, spin: turn },
          { z: 1.135, count: 24, dotScale: 0.0135, alphaMain: 0.28, alphaHot: 0.42, spin: -turn * 0.55 },
        ];
        for (const tier of tiers) {
          const rTier = pupilPx * ((1 - camZ) / (tier.z - camZ));
          if (rTier < 12) continue;
          const baseDot = clamp(pupilPx * tier.dotScale, 1.0, 3.2);
          const echoMain = new Path2D();
          const echoHot = new Path2D();
          for (let k = 0; k < tier.count; k++) {
            const a = (k / tier.count) * TAU + tier.spin;
            const ex = cx + Math.cos(a) * rTier;
            const ey = cy + Math.sin(a) * rTier;
            const isReticle = k % (tier.count / 12) === 0;
            const dr = isReticle ? baseDot * 1.3 : baseDot * 0.8;
            const path = isReticle ? echoHot : echoMain;
            path.moveTo(ex + dr, ey);
            path.arc(ex, ey, dr, 0, TAU);
          }
          ctx.globalAlpha = tier.alphaMain * echoFade;
          ctx.fillStyle = CRIMSON;
          ctx.fill(echoMain);
          ctx.globalAlpha = tier.alphaHot * echoFade;
          ctx.fillStyle = ENERGY;
          ctx.fill(echoHot);
        }
      }

      // 3. Twelve crisp optical reticle ticks seated on the pupil rim (matching HalftoneEye TAU/12)
      const tickFade = ringA * (1 - smooth(0.76, 0.96, zoom));
      if (tickFade > 0.01) {
        const tickIn = pupilPx + 1;
        const tickLen = clamp(pupilPx * 0.085, 4, 15);
        ctx.strokeStyle = ENERGY;
        ctx.lineWidth = clamp(1 + zoom * 0.6, 1, 1.5);
        ctx.globalAlpha = 0.62 * tickFade;
        ctx.beginPath();
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * TAU - turn * 0.65;
          const ca = Math.cos(a), sa = Math.sin(a);
          ctx.moveTo(cx + ca * tickIn, cy + sa * tickIn);
          ctx.lineTo(cx + ca * (tickIn + tickLen), cy + sa * (tickIn + tickLen));
        }
        ctx.stroke();

        // Fine single crimson-rim hairline framing the aperture
        ctx.globalAlpha = 0.36 * tickFade;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, pupilPx + 0.5, 0, TAU);
        ctx.stroke();
      }

      ctx.restore();
    }


    function draw(progress: number) {
      if (W < 2 || H < 2) return;
      const t = lerp(3.18, 5.25, progress);
      const push = clamp((t - 3.50) / 1.70, 0, 1);
      const zoom = push ** 3 * (push * (push * 6 - 15) + 10);
      const blink = reduced.matches ? 0 : blinkAmount(clock - blinkAt) * (1 - smooth(0, 0.34, progress));
      const { cx, cy, pupil, camZ, endZ } = project(zoom, blink);
      const alpha = 1 - smooth(4.92, 5.22, t);

      if (stage && (progress !== previous || needsDraw)) {
        const split = smooth(3.24, 3.74, t);
        const lift = smooth(3.44, 3.94, t);
        const pan = 1 - smooth(0.48, 0.92, zoom);
        const nextView = progress < 0.24 ? "hero" : progress < 0.95 ? "push" : "chat";
        if (view !== nextView) {
          view = nextView;
          scene!.onView(view);
        }
        stage.style.setProperty("--lp-title-shift", `${split * Math.min(148, W * 0.28)}px`);
        stage.style.setProperty("--lp-title-alpha", String(1 - smooth(3.26, 3.70, t)));
        stage.style.setProperty("--lp-hero-alpha", String(1 - smooth(3.21, 3.63, t)));
        stage.style.setProperty("--lp-quote-alpha", String(1 - smooth(3.68, 4.02, t)));
        stage.style.setProperty("--lp-quote-y", `${(cy - quote.y) * lift}px`);
        stage.style.setProperty("--lp-quote-scale", String(lerp(1, 0.66, lift)));
        stage.style.setProperty("--lp-portal-alpha", String(smooth(3.83, 4.11, t)));
        stage.style.setProperty("--lp-portal-chrome", String(smooth(4.38, 4.98, t)));
        stage.style.setProperty("--lp-portal-origin", `${cx}px ${cy}px`);
        stage.style.setProperty("--lp-portal-x", `${(cx - target.x) * pan}px`);
        stage.style.setProperty("--lp-portal-y", `${(cy - target.y) * pan}px`);
        stage.style.setProperty("--lp-portal-scale", String((1.24 - endZ) / (1.24 - camZ)));
      }

      const rise = reduced.matches || progress > 0 ? 1 : smooth(RISE[0], RISE[1], clock);
      cv!.style.opacity = String(alpha * rise);
      if (alpha <= 0) return;
      const hole = smooth(3.60, 3.94, t);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const light = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(W * 0.55, H * 0.54));
      light.addColorStop(0, `rgb(${Math.round(29 + 25 * zoom)} 14 23)`);
      light.addColorStop(1, "#0b0c0e");
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      if (hole > 0) ctx.arc(cx, cy, pupil * (0.84 + 0.18 * hole), 0, TAU, true);
      ctx.fillStyle = light;
      ctx.fill("evenodd");
      const fieldAlpha = 1 - smooth(0.08, 0.52, zoom);
      if (fieldAlpha > 0) {
        ctx.save();
        ctx.clip("evenodd");
        ctx.globalAlpha = fieldAlpha;
        ctx.fillStyle = "rgba(243,240,234,0.10)";
        ctx.fill(field);
        ctx.restore();
      }
      drawEye(reduced.matches ? SETTLE : Math.max(clock, progress > 0 ? SETTLE : 0), blink, 1 - 0.55 * zoom);
      if (progress > 0) drawApertureOptical(t, zoom, cx, cy, pupil, camZ, hole);
    }

    function frame(now: number) {
      raf = 0;
      const progress = !reduced.matches && travel > 0 ? clamp((window.scrollY - start) / travel, 0, 1) : 0;
      if (!visible && !needsDraw && previous === progress) return;
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now;
      clock += dt;
      if (!pointerSeen) {
        const wander = 1 - smooth(SETTLE - 1.4, SETTLE, clock);
        tpx = 10 * Math.sin(clock * 0.4) * wander;
        tpy = 2.5 * Math.sin(clock * 0.29) * wander;
      }
      const tx = progress > 0 ? 0 : tpx, ty = progress > 0 ? 0 : tpy;
      const ease = 1 - Math.exp(-dt * 5);
      px += (tx - px) * ease;
      py += (ty - py) * ease;
      const busy = !reduced.matches && (
        clock < SETTLE || clock - blinkAt < BLINK_LEN || Math.abs(tx - px) > REST || Math.abs(ty - py) > REST
      );
      if (needsDraw || progress !== previous || (visible && progress < 1 && busy)) draw(progress);
      needsDraw = false;
      previous = progress;
      if (visible && busy && progress < 1) wake();
      else last = 0;
    }

    function wake() {
      if (!raf) raf = requestAnimationFrame(frame);
    }

    const pointer = (event: PointerEvent) => {
      if (reduced.matches || event.pointerType !== "mouse" || !visible || previous > 0 || W < 2) return;
      const rect = wrap.getBoundingClientRect();
      pointerSeen = true;
      tpx = clamp((event.clientX - rect.left - W / 2) / (W * 0.5), -1, 1) * 34;
      tpy = clamp((event.clientY - rect.top - eyeHeight / 2) / (eyeHeight * 0.6), -1, 1) * 7;
      wake();
    };
    const blinkNow = () => {
      if (reduced.matches || previous > 0) return;
      if (clock - blinkAt > BLINK_LEN) blinkAt = clock;
      wake();
    };
    let idle = 0;
    const scheduleBlink = () => {
      idle = window.setTimeout(() => {
        if (visible && !document.hidden) blinkNow();
        scheduleBlink();
      }, 1000 * lerp(BLINK_EVERY[0], BLINK_EVERY[1], Math.random()));
    };
    idle = window.setTimeout(scheduleBlink, 1000 * BLINK_AT);
    const intersection = typeof IntersectionObserver === "function" ? new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      needsDraw = visible;
      last = 0;
      if (visible) wake();
    }) : null;
    intersection?.observe(opening ?? wrap);
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    resize?.observe(wrap);
    if (opening) resize?.observe(opening);
    if (scene?.chatQuote.current) resize?.observe(scene.chatQuote.current);
    if (scene?.heroQuote.current) resize?.observe(scene.heroQuote.current);
    if (scene?.eyeSpace.current) resize?.observe(scene.eyeSpace.current);
    if (opening) window.addEventListener("scroll", wake, { passive: true });
    window.addEventListener("resize", measure);
    window.addEventListener("pointermove", pointer, { passive: true });
    reduced.addEventListener("change", measure);
    wrap.addEventListener("click", blinkNow);
    measure();

    return () => {
      cancelAnimationFrame(raf);
      intersection?.disconnect();
      resize?.disconnect();
      window.removeEventListener("scroll", wake);
      window.removeEventListener("resize", measure);
      window.removeEventListener("pointermove", pointer);
      reduced.removeEventListener("change", measure);
      wrap.removeEventListener("click", blinkNow);
      window.clearTimeout(idle);
      cv.style.opacity = "";
    };
  }, [scene]);

  return (
    <div ref={wrapRef} className={className}>
      <canvas ref={canvasRef} role="img" aria-label="bluff's halftone eye" />
    </div>
  );
}
