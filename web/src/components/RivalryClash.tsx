// Two friends on one take: the caller (left, crimson) against the fader (right, bone), with The Tell as the knot
// between their rails. A market swing moves the knot toward whoever's winning and rewrites both P&L figures.
// "play clash" pulls the rails back, slams them into the knot, then lets them settle on the new split.
// The swing is a demo move picked here, so the readout says so (BRAND_KIT.md §6: every demo figure is labelled).
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import nod from "../../../docs/brand/bluff-nod.svg";
import pokerFace from "../../../docs/brand/bluff-poker-face.svg";
import smirk from "../../../docs/brand/bluff-smirk.svg";
import { signedUsd, usd } from "../lib/payoff.ts";
import "./motion.css";

export interface RivalryClashProps {
  quote: string;
  subject: string;
  caller: { name: string; amountUsd: number; sideLabel: string };
  fader: { name: string; amountUsd: number; sideLabel: string };
}

const SWING = 15; // the slider runs −15% to +15%
const VERDICT = 10; // from here on, the take has a winner, not a leader
const OPENING_MOVE = -6; // the first clash when the stage scrolls into view
const RECOIL_MS = 200;
const IMPACT_MS = 240;
const SETTLE_MS = 560;

type Phase = "idle" | "recoil" | "impact" | "settled" | "drag";

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Counts toward `target` with an ease-out; `durationMs` 0 jumps straight there. */
function useTween(target: number, durationMs: number): number {
  const [value, setValue] = useState(target);
  const current = useRef(target);
  useEffect(() => {
    if (durationMs <= 0) {
      current.current = target;
      setValue(target);
      return;
    }
    const from = current.current;
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      // A frame's timestamp can be a little earlier than `start`, so clamp at 0 or the figure flips sign.
      const k = Math.max(0, Math.min(1, (now - start) / durationMs));
      current.current = from + (target - from) * (1 - (1 - k) ** 3);
      setValue(current.current);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, durationMs]);
  return value;
}

function verdict(move: number, props: RivalryClashProps): string {
  const { caller, fader } = props;
  if (move === 0) return "dead even. neither of you has moved.";
  if (move >= VERDICT) return `${caller.name} called it. ${fader.name} owes the group an apology.`;
  if (move <= -VERDICT) return `the fade landed. ${caller.name} is suddenly very quiet.`;
  if (move > 0) return `${caller.name}'s calling it and up ${usd((caller.amountUsd * move) / 100, true)}.`;
  return `${fader.name}'s fading ${caller.name} and up ${usd((fader.amountUsd * -move) / 100, true)}.`;
}

/** A new swing on the other side of the line, so every replay changes who's ahead. */
function nextMove(current: number): number {
  const size = 4 + Math.floor(Math.random() * (SWING - 3)); // 4..15
  const sign = current > 0 ? -1 : current < 0 ? 1 : Math.random() < 0.5 ? -1 : 1;
  return sign * size;
}

function Figure(props: { value: number }) {
  const f = signedUsd(props.value);
  return <p className={`rc-pnl num tone-${f.tone}`}>{f.text}</p>;
}

export function RivalryClash(props: RivalryClashProps) {
  const { caller, fader, subject } = props;
  const [move, setMove] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [shock, setShock] = useState(0);
  const root = useRef<HTMLElement>(null);
  const knot = useRef<HTMLSpanElement>(null);
  const timers = useRef<number[]>([]);

  const shown = useTween(move, phase === "settled" && !reducedMotion() ? SETTLE_MS : 0);

  const clearTimers = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };

  const hit = useCallback(() => {
    if (reducedMotion()) return;
    setShock((n) => n + 1);
    knot.current?.animate?.(
      [{ transform: "scale(1)" }, { transform: "scale(0.88)", offset: 0.3 }, { transform: "scale(1)" }],
      { duration: 320, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }, []);

  const play = useCallback(
    (to: number, fromIdle = false) => {
      clearTimers();
      if (reducedMotion()) {
        setMove(to);
        setPhase("settled");
        return;
      }
      const later = (ms: number, fn: () => void) => timers.current.push(window.setTimeout(fn, ms));
      const recoil = fromIdle ? 0 : RECOIL_MS;
      if (fromIdle) setPhase("impact");
      else {
        setPhase("recoil");
        later(recoil, () => setPhase("impact"));
      }
      later(recoil + IMPACT_MS, () => {
        hit();
        setMove(to);
        setPhase("settled");
      });
    },
    [hit],
  );

  // The first clash waits until the stage is actually on screen.
  useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver !== "function" || reducedMotion()) {
      play(OPENING_MOVE, true);
      return clearTimers;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          play(OPENING_MOVE, true);
        }
      },
      { threshold: 0.4 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      clearTimers();
    };
  }, [play]);

  const share = 0.5 + (Math.max(-SWING, Math.min(SWING, move)) / SWING) * 0.38;
  const rails =
    phase === "idle" ? [0, 0] : phase === "recoil" ? [0.18, 0.18] : phase === "impact" ? [0.5, 0.5] : [share, 1 - share];
  const knotAt = phase === "settled" || phase === "drag" ? share : 0.5;
  const face = move > 0 ? "nod" : move < 0 ? "smirk" : "poker";
  const faceLabel = move > 0 ? `bluff nods: ${caller.name} leads` : move < 0 ? `bluff smirks: ${fader.name} leads` : "bluff, poker face: dead even";
  const leader = move > 0 ? "caller" : move < 0 ? "fader" : null;
  const swingText = move === 0 ? `${subject} flat` : `${subject} ${move > 0 ? "+" : "−"}${Math.abs(move)}%`;

  const onSlide = (value: number) => {
    clearTimers();
    setPhase("drag");
    setMove(value);
  };

  return (
    <section
      ref={root}
      className="rc"
      data-phase={phase}
      data-leader={leader ?? "even"}
      aria-label={`${caller.name} calls, ${fader.name} fades`}
    >
      <p className="rc-quote">“{props.quote}”</p>

      <div className="rc-sides">
        <div className={`rc-side rc-side-caller${leader === "fader" ? " is-behind" : ""}`}>
          <p className="rc-name">
            <span className="rc-chip rc-chip-caller" aria-hidden="true" />
            {caller.name}
          </p>
          <p className="rc-bet num">
            {caller.sideLabel} · {usd(caller.amountUsd)}
          </p>
          <Figure value={(caller.amountUsd * shown) / 100} />
        </div>
        <div className={`rc-side rc-side-fader${leader === "caller" ? " is-behind" : ""}`}>
          <p className="rc-name">
            {fader.name}
            <span className="rc-chip rc-chip-fader" aria-hidden="true" />
          </p>
          <p className="rc-bet num">
            {fader.sideLabel} · {usd(fader.amountUsd)}
          </p>
          <Figure value={(-fader.amountUsd * shown) / 100} />
        </div>
      </div>

      <div className="rc-field" style={{ "--rc-l": rails[0], "--rc-r": rails[1], "--rc-k": knotAt } as CSSProperties}>
        <span className="rc-rail rc-rail-caller" aria-hidden="true" />
        <span className="rc-rail rc-rail-fader" aria-hidden="true" />
        <span className="rc-even" aria-hidden="true" />
        <span className="rc-knot-track">
          <span ref={knot} className="rc-knot" role="img" aria-label={faceLabel}>
            {shock > 0 && <span key={shock} className="rc-shock" aria-hidden="true" />}
            <img src={pokerFace} alt="" className={face === "poker" ? "is-on" : undefined} />
            <img src={nod} alt="" className={face === "nod" ? "is-on" : undefined} />
            <img src={smirk} alt="" className={face === "smirk" ? "is-on" : undefined} />
          </span>
        </span>
      </div>

      <p className="rc-verdict" aria-live="polite">
        {verdict(move, props)}
      </p>

      <div className="rc-controls">
        <label className="rc-swing">
          <span className="rc-swing-label">
            <span>move {subject} price</span>
            <span className="num">{swingText}</span>
          </span>
          <input
            type="range"
            min={-SWING}
            max={SWING}
            step={1}
            value={move}
            aria-valuetext={swingText}
            onChange={(e) => onSlide(Number(e.currentTarget.value))}
            onPointerUp={hit}
            onKeyUp={(e) => {
              if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End" || e.key.startsWith("Page")) hit();
            }}
          />
        </label>
        <button type="button" className="rc-play" onClick={() => play(nextMove(move))}>
          {move > 0 ? `dump ${subject}` : `rally ${subject}`}
        </button>
      </div>
    </section>
  );
}
