// The Tell, in 2px Bayer halftone: graphite lids and a crimson iris on the paper, no frame. It never moves. Where
// there's no canvas (jsdom, a browser that refuses one) the same eye is drawn as a plain SVG line drawing.
import { useLayoutEffect, useRef, useState } from "react";
import { context2d, drawEye } from "../lib/bayer.ts";
import "./bayer.css";

const W = 276;
const H = 116;

export function BayerEye({ className }: { className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(true);

  useLayoutEffect(() => {
    const ctx = canvas.current && context2d(canvas.current, W, H);
    if (!ctx) {
      setDrawn(false);
      return;
    }
    drawEye(ctx, W, H);
  }, []);

  const cls = `bayer-eye${className ? ` ${className}` : ""}`;
  if (!drawn) {
    return (
      <svg className={`${cls} bayer-eye-svg`} viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label="the bluff eye">
        <path className="bayer-eye-brow" d="M52 30 Q138 2 224 30" />
        <path className="bayer-eye-lid" d="M22 62 Q138 -6 254 62 Q138 132 22 62 Z" />
        <circle className="bayer-eye-iris" cx={154} cy={64} r={27} />
        <circle className="bayer-eye-pupil" cx={154} cy={64} r={11} />
        <circle className="bayer-eye-glint" cx={145} cy={55} r={6} />
      </svg>
    );
  }
  return <canvas ref={canvas} className={cls} style={{ width: W, height: H }} role="img" aria-label="the bluff eye" />;
}
