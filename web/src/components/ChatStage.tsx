// The landing's live stage: four scripted iMessage threads (Build · Check-in · Group call · Split), played on a
// timer with no network, model or randomness. Every focal line is a real one, from docs/CHARACTER.md §7 and
// server/src/bot/tab-voice.ts; "you" are sam throughout. Typing the amount is a trade's confirmation, so only Split,
// where a thumbs-up tapback really is the payer's approval, shows one. The first scene is complete on first paint, so nothing
// shifts or flashes. Once the stage is 40% visible the scenes play and loop; choosing a scene plays it and stops the
// loop. While it loops, a pointer resting on the stage or focus inside it holds the clock (and the tab's progress
// line) where it is, so a line can be read; leaving picks up the remaining time. With reduced motion (or no
// IntersectionObserver) each scene is shown whole and the switcher just swaps them.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import mark from "../../../docs/brand/focal-mark-mid.svg";
import { DotMix, DotRow, OddsGrid } from "./Dots.tsx";
import { HorizonChart } from "./HorizonChart.tsx";
import "./stage.css";

type Card = "portfolio" | "holding" | "event";

type Step = { wait: number } & (
  | { kind: "text"; from: string; text: string }
  | { kind: "card"; from: "focal"; card: Card }
  | { kind: "filled"; from: "focal"; text: string; dots: number; note: string }
  | { kind: "tap"; target: number }
);

interface Scene {
  key: string;
  label: string;
  thread: { title: string; group: boolean };
  /** When the thread opens, for the centred line Messages starts with: "iMessage · Today 2:14 PM". */
  stamp: string;
  steps: readonly Step[];
}

const DM = { title: "focal", group: false };
const GROUP = { title: "the group", group: true };

export const SCENES: readonly Scene[] = [
  {
    key: "build",
    label: "Build",
    thread: DM,
    stamp: "Today 9:02 AM",
    steps: [
      { wait: 300, kind: "text", from: "you", text: "rate cuts send money back into ai and crypto this year, no memes" },
      { wait: 1400, kind: "card", from: "focal", card: "portfolio" },
      { wait: 1900, kind: "text", from: "you", text: "invest 100" },
      { wait: 1400, kind: "filled", from: "focal", text: "filled. $99.82 deployed on solana.", dots: 3, note: "3 legs filled" },
    ],
  },
  {
    key: "checkin",
    label: "Check-in",
    thread: DM,
    stamp: "Today 2:18 PM",
    steps: [
      { wait: 1100, kind: "text", from: "focal", text: "sam — nvda is up 12% since entry (+$3.99)." },
      { wait: 1900, kind: "text", from: "you", text: "portfolio" },
      { wait: 1100, kind: "card", from: "focal", card: "holding" },
    ],
  },
  {
    key: "group",
    label: "Group call",
    thread: GROUP,
    stamp: "Today 4:52 PM",
    steps: [
      { wait: 300, kind: "text", from: "maya", text: "fed cuts in december, calling it" },
      { wait: 1200, kind: "text", from: "dev", text: "no shot" },
      { wait: 2200, kind: "text", from: "focal", text: "priced that on solana if anyone wants in." },
      { wait: 900, kind: "card", from: "focal", card: "event" },
      { wait: 1800, kind: "text", from: "you", text: "invest 20" },
      { wait: 1400, kind: "filled", from: "focal", text: "filled. yes on fed cuts in december $20.", dots: 1, note: "1 leg filled" },
    ],
  },
  {
    key: "split",
    label: "Split",
    thread: GROUP,
    stamp: "Today 8:30 PM",
    steps: [
      { wait: 300, kind: "text", from: "dev", text: "split 84 4 ways for dinner" },
      { wait: 1100, kind: "text", from: "focal", text: "$84 for dinner, 4 ways: dev, maya, sam, jo. $21 each. dev, 👍 if that's right." },
      { wait: 1500, kind: "tap", target: 1 },
      { wait: 1200, kind: "text", from: "maya", text: "pay dev" },
      { wait: 1100, kind: "text", from: "focal", text: "maya, $21 to dev from your focal wallet. 👍 to send." },
      { wait: 1500, kind: "tap", target: 4 },
      { wait: 1100, kind: "filled", from: "focal", text: "paid. $21 usdc, maya to dev, on chain. maya's square with dev.", dots: 1, note: "1 payment settled" },
    ],
  },
];

/** How long focal "types" before a line lands, inside that line's wait. */
const TYPING = 650;
/** How long a finished scene holds before the next one plays. */
const DWELL = 4200;

const sceneMs = (scene: Scene, complete: boolean) => (complete ? 0 : scene.steps.reduce((ms, s) => ms + s.wait, 0)) + DWELL;
const typed = (step: Step | undefined) => !!step && "from" in step && step.from === "focal";

function useStageMotion(root: RefObject<HTMLElement | null>) {
  const [visible, setVisible] = useState(false);
  const [still, setStill] = useState(true);
  useEffect(() => {
    const el = root.current;
    const reduce = typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!el || reduce || typeof IntersectionObserver === "undefined") return;
    setStill(false);
    const io = new IntersectionObserver(([entry]) => setVisible(!!entry && entry.intersectionRatio >= 0.4), { threshold: [0, 0.4, 0.6] });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);
  return { still, visible: !still && visible };
}

/**
 * One step of the scene clock: `fn` after `ms`, unless the effect is torn down first, in which case the time left is
 * kept against `id` so the same step resumes where it was held instead of starting over.
 */
function useHeldClock() {
  const left = useRef<{ id: string; ms: number } | null>(null);
  return (id: string, ms: number, fn: () => void) => {
    const rest = left.current?.id === id ? left.current.ms : ms;
    const start = performance.now();
    let done = false;
    const t = setTimeout(() => {
      done = true;
      left.current = null;
      fn();
    }, rest);
    return () => {
      clearTimeout(t);
      if (!done) left.current = { id, ms: Math.max(0, rest - (performance.now() - start)) };
    };
  };
}

export function ChatStage({ className }: { className?: string }) {
  const base = useId();
  const root = useRef<HTMLDivElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const log = useRef<HTMLOListElement>(null);
  const { still, visible: onScreen } = useStageMotion(root);
  const [held, setHeld] = useState(false);
  const [auto, setAuto] = useState(true);
  // Holding pauses the loop; a scene someone chose plays out under their pointer.
  const playing = onScreen && !(held && auto);
  const after = useHeldClock();
  const [at, setAt] = useState(0);
  const [shown, setShown] = useState(SCENES[0]!.steps.length);
  const [typing, setTyping] = useState(false);
  // Bumps each time a scene starts, so the progress hairline restarts with it.
  const [run, setRun] = useState(0);
  const scene = SCENES[at]!;

  useEffect(() => {
    if (!playing) return;
    const id = `${run}:${shown}:${typing}`;
    const next = scene.steps[shown];
    if (next) {
      if (typed(next) && !typing) return after(id, Math.max(0, next.wait - TYPING), () => setTyping(true));
      return after(id, typed(next) ? TYPING : next.wait, () => {
        setTyping(false);
        setShown((n) => n + 1);
      });
    }
    if (!auto) return;
    return after(id, DWELL, () => {
      setAt((i) => (i + 1) % SCENES.length);
      setShown(0);
      setRun((r) => r + 1);
    });
    // `after` only reads a ref, so a fresh copy each render changes nothing.
  }, [playing, scene, shown, typing, auto, run]);

  function choose(i: number) {
    setAuto(false);
    setTyping(false);
    setAt(i);
    setShown(still ? SCENES[i]!.steps.length : 0);
    setRun((r) => r + 1);
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const next = e.key === "Home" ? 0 : e.key === "End" ? SCENES.length - 1 : step ? (at + step + SCENES.length) % SCENES.length : -1;
    if (next < 0) return;
    e.preventDefault();
    choose(next);
    tabs.current[next]?.focus();
  }

  // A thread reads from the top, under its timestamp, as Messages does; once it outgrows the stage it anchors to the
  // newest line and the oldest leave from the top.
  const [full, setFull] = useState(false);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    const measure = () => {
      const first = el.firstElementChild as HTMLElement | null;
      const last = el.lastElementChild as HTMLElement | null;
      if (!first || !last) return;
      const pad = parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom);
      setFull(last.offsetTop + last.offsetHeight - first.offsetTop > el.clientHeight - pad);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [at, shown, typing]);

  const visible = scene.steps.slice(0, shown);
  const taps = new Set(visible.flatMap((s) => (s.kind === "tap" ? [s.target] : [])));

  return (
    <div
      ref={root}
      className={`stage${run > 0 && !still ? " stage-live" : ""}${onScreen ? " stage-on" : ""}${className ? ` ${className}` : ""}`}
      onPointerEnter={(e) => e.pointerType === "mouse" && setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setHeld(false)}
    >
      <div className="stage-surface" role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${at}`}>
        <ThreadHead thread={scene.thread} />
        <ol ref={log} className={`thread${full ? " thread-full" : ""}`} role="log" aria-live="off" aria-label={`${scene.label}: an iMessage thread with focal`}>
          <li className="msg-time">
            iMessage · {scene.stamp}
          </li>
          {visible.map((step, i) => {
            if (step.kind === "tap") return null;
            const prev = visible.slice(0, i).reverse().find((s) => s.kind !== "tap");
            const named = scene.thread.group && step.from !== "you" && !(prev && "from" in prev && prev.from === step.from);
            return (
              <Message
                key={i}
                from={step.from}
                name={named ? step.from : null}
                tapped={taps.has(i)}
                wide={step.kind === "card"}
                sheen={step.kind === "card" && step.card === "portfolio"}
                receipt={
                  step.kind === "filled" ? (
                    <>
                      <DotRow count={step.dots} />
                      <span className="num">{step.note}</span>
                    </>
                  ) : null
                }
              >
                {step.kind === "text" && step.text}
                {step.kind === "card" && <ChatCard card={step.card} />}
                {step.kind === "filled" && step.text}
              </Message>
            );
          })}
          {typing && (
            <li className="msg msg-in msg-typing" aria-hidden="true">
              <span className="bubble">
                <i />
                <i />
                <i />
              </span>
            </li>
          )}
        </ol>
      </div>
      <div className="stage-tabs" role="tablist" aria-label="scenes" onKeyDown={onKey}>
        {SCENES.map((s, i) => (
          <button
            key={s.key}
            ref={(el) => {
              tabs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${i}`}
            aria-controls={`${base}-panel`}
            aria-selected={i === at}
            tabIndex={i === at ? 0 : -1}
            className="stage-tab"
            onClick={() => choose(i)}
          >
            {s.label}
            {i === at && auto && !still && (
              <span
                key={run}
                className="stage-progress"
                style={{ animationDuration: `${sceneMs(s, run === 0)}ms`, animationPlayState: playing ? "running" : "paused" }}
                aria-hidden="true"
              />
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Messages' own header: the avatar centred over the thread's name. */
function ThreadHead({ thread }: { thread: Scene["thread"] }) {
  return (
    <header className="thread-head">
      {thread.group ? (
        <span className="thread-faces" aria-hidden="true">
          {["m", "d", "j"].map((c) => (
            <span key={c}>{c}</span>
          ))}
        </span>
      ) : (
        <img src={mark} alt="" width={40} height={40} />
      )}
      <span className="thread-title">{thread.title}</span>
    </header>
  );
}

function Message(props: { from: string; name: string | null; tapped: boolean; wide: boolean; sheen?: boolean; receipt: ReactNode; children: ReactNode }) {
  const out = props.from === "you";
  return (
    <li className={`msg ${out ? "msg-out" : "msg-in"}${props.wide ? " msg-wide" : ""}${props.sheen ? " msg-sheen" : ""}`}>
      {props.name && <span className="msg-name">{props.name}</span>}
      <span className="bubble">
        {props.children}
        {props.tapped && (
          <span className="tapback" role="img" aria-label="thumbs up">
            <ThumbsUp />
          </span>
        )}
      </span>
      {/* Where Messages puts "Delivered": the fill's dots and what they count, under the bubble. */}
      {props.receipt && <span className="msg-receipt">{props.receipt}</span>}
    </li>
  );
}

/** A monochrome thumbs-up, drawn rather than the yellow emoji: 1em square, in the text's colour. */
export function ThumbsUp({ className }: { className?: string }) {
  return (
    <svg className={`thumb${className ? ` ${className}` : ""}`} viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true">
      <path d="M1.5 7h2.75v7.5H1.5zM5.75 14.5V7.2l2.8-5c.3-.5.85-.65 1.35-.4.8.4 1.2 1.3 1 2.15L10.3 6.5h3.15c.95 0 1.65.9 1.4 1.8l-1.25 5c-.2.7-.8 1.2-1.5 1.2z" />
    </svg>
  );
}

/** An example path for the check-in card: flat, a dip, then the climb to +$3.99, NVDA's 12% since entry. */
const CHECKIN_PATH = [100, 100.4, 99.6, 99.1, 100.2, 101.4, 100.9, 102.2, 103.4, 102.8, 104.1, 103.81];

function ChatCard({ card }: { card: Card }) {
  if (card === "portfolio") {
    return (
      <span className="ccard">
        <span className="ccard-title">Rate-cut AI &amp; crypto</span>
        <span className="ccard-rows">
          {[
            ["SOL · Jupiter Spot", "33.3%"],
            ["JUP · Jupiter Spot", "33.3%"],
            ["NVDA · Phoenix 1x", "33.3%"],
          ].map(([name, share]) => (
            <span key={name} className="ccard-row">
              <span>{name}</span>
              <span className="num">{share}</span>
            </span>
          ))}
        </span>
        <DotMix
          className="ccard-mix"
          parts={[
            { venue: "spot", weight: 1 },
            { venue: "spot", weight: 1 },
            { venue: "perp", weight: 1 },
          ]}
          label="equal weights: two spot holdings and one 1x perp"
        />
        <span className="ccard-out">
          <s>BONK, WIF</s> skipped memecoins.
        </span>
        <span className="ccard-foot num">min $15 · invest 100</span>
      </span>
    );
  }
  if (card === "holding") {
    return (
      <span className="ccard">
        <span className="ccard-title">Rate-cut AI &amp; crypto</span>
        <span className="ccard-figure">
          <span className="num">$103.81</span>
          <span className="num tone-gain">▲ +$3.99</span>
        </span>
        <HorizonChart className="ccard-chart tone-gain" values={CHECKIN_PATH} label="example: the portfolio's path since entry, up $3.99" />
        <span className="ccard-foot">fold closes it.</span>
      </span>
    );
  }
  return (
    <span className="ccard">
      <span className="ccard-title">Fed cuts in December</span>
      <span className="ccard-sub">YES · Jupiter Predictions</span>
      <span className="ccard-odds">
        <OddsGrid className="ccard-grid" filled={62} label="62 in 100 odds" />
        <span className="ccard-price">
          <span className="num">62¢</span>
          <span>pays $1 if it happens</span>
        </span>
      </span>
      <span className="ccard-foot num">min $5 · invest 20 · fade 20</span>
    </span>
  );
}
