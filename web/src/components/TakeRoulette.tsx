// "spin a take": a mechanical reel for the take studio. Three rows show through an obsidian window, the middle one
// on the payline between the window's notches. A spin runs 8 to 10 stops in 1.15 s on one decelerating curve, locks
// onto a take that isn't the current one, settles, then hands it to onSelect.
// The reel is rebuilt after every spin so the strip never grows: what's on screen before and after the reset is the
// same three rows, so the swap can't be seen.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import "./motion.css";

export interface RouletteTake {
  text: string;
  tag: string; // e.g., "nvda", "btc", "sol", "fed", "tsla", "gold"
}

export interface TakeRouletteProps {
  takes: readonly RouletteTake[];
  disabled?: boolean;
  onSelect: (take: RouletteTake) => void;
}

const SPIN_MS = 1150; // matches .rl-strip.is-spinning in motion.css
const HALF_TURNS_PER_SPIN = 3; // the icon's notches end level again after every spin

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function pick(takes: readonly RouletteTake[], not?: RouletteTake): RouletteTake {
  const pool = takes.length > 1 && not ? takes.filter((t) => t.text !== not.text) : takes;
  return pool[Math.floor(Math.random() * pool.length)]!;
}

/** The resting reel: the row above, the take on the payline, the row below. */
function restingReel(takes: readonly RouletteTake[], at: RouletteTake): RouletteTake[] {
  const i = Math.max(0, takes.findIndex((t) => t.text === at.text));
  const n = takes.length;
  return [takes[(i - 1 + n) % n]!, at, takes[(i + 1) % n]!];
}

function NotchedWheel(props: { turns: number }) {
  return (
    <svg
      className="rl-wheel"
      viewBox="0 0 512 512"
      width="18"
      height="18"
      aria-hidden="true"
      style={{ transform: `rotate(${props.turns * 180}deg)` }}
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M509.47 291.91A256 256 0 0 1 2.53 291.91A36 36 0 0 0 2.53 220.09A256 256 0 0 1 509.47 220.09A36 36 0 0 0 509.47 291.91ZM256 160A96 96 0 1 0 256 352A96 96 0 1 0 256 160Z"
      />
    </svg>
  );
}

export function TakeRoulette(props: TakeRouletteProps) {
  const { takes, onSelect } = props;
  const [reel, setReel] = useState<RouletteTake[]>(() => (takes[0] ? restingReel(takes, takes[0]) : []));
  const [offset, setOffset] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [turns, setTurns] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const current = reel[offset + 1];

  useEffect(() => () => window.clearTimeout(timer.current), []);

  // New takes from the parent: keep the one on the payline if it's still there, otherwise start from the first.
  useEffect(() => {
    if (spinning) return;
    const first = takes[0];
    if (!first) return setReel([]);
    const keep = current && takes.some((t) => t.text === current.text) ? current : first;
    setReel(restingReel(takes, keep));
    setOffset(0);
  }, [takes]); // only a change of takes rebuilds the reel, never a spin

  const canSpin = !props.disabled && !spinning && takes.length > 1 && current !== undefined;

  function spin() {
    if (!canSpin || !current) return;
    const chosen = pick(takes, current);

    if (reducedMotion()) {
      setReel(restingReel(takes, chosen));
      setOffset(0);
      onSelect(chosen);
      return;
    }

    // 8 to 10 stops, the last one the chosen take; no take sits next to itself on the strip.
    const stops = 8 + Math.floor(Math.random() * 3);
    const strip: RouletteTake[] = [reel[offset]!, current];
    for (let i = 0; i < stops - 1; i++) {
      let next = pick(takes, strip[strip.length - 1]);
      if (i === stops - 2 && next.text === chosen.text) next = pick(takes.filter((t) => t.text !== chosen.text), strip[strip.length - 1]);
      strip.push(next);
    }
    strip.push(chosen, pick(takes, chosen));

    setReel(strip);
    setOffset(stops);
    setSpinning(true);
    setTurns((t) => t + HALF_TURNS_PER_SPIN);

    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setReel(strip.slice(stops, stops + 3));
      setOffset(0);
      setSpinning(false);
      body.current?.animate?.(
        [{ transform: "translateY(0)" }, { transform: "translateY(3px)", offset: 0.35 }, { transform: "translateY(0)" }],
        { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      onSelect(chosen);
    }, SPIN_MS);
  }

  return (
    <div className="rl">
      <div className="rl-window" aria-hidden="true">
        <div ref={body} className="rl-body">
          <div className={`rl-strip${spinning ? " is-spinning" : ""}`} style={{ "--rl-o": offset } as CSSProperties}>
            {reel.map((t, i) => (
              <div key={i} className="rl-row">
                <span className="rl-tag">{t.tag}</span>
                <span className="rl-text">“{t.text}”</span>
              </div>
            ))}
          </div>
        </div>
        <span className="rl-shade rl-shade-top" />
        <span className="rl-shade rl-shade-bottom" />
      </div>
      <p className="mo-sr" aria-live="polite">
        {spinning ? "spinning" : current ? `on the reel: ${current.text}` : ""}
      </p>
      <button type="button" className="rl-spin" onClick={spin} disabled={!canSpin}>
        <NotchedWheel turns={turns} />
        spin a take
      </button>
    </div>
  );
}
