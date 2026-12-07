// The landing's live stage: four scripted threads (Invest · Analysts · Group call · Split) on a dark glass slab,
// played on a timer with no network, model or randomness. Every focal line is a real one, from docs/CHARACTER.md §7–8
// and server/src/bot/tab-voice.ts; "you" are sam throughout.
//
// Three scenes hand the visitor the confirm: the draft (`invest 100`, `invest 20`) or the 👍 waits in the composer, and
// pressing it lands the fill, tells the page (`onConfirm`, which pulls the hero field into focus) and prints the
// on-chain receipt. Left alone while the stage loops, the confirm presses itself after a beat so the story finishes.
//
// The stage opens on Invest at its confirm: the belief and the portfolio are already there on first paint (nothing
// shifts or flashes), with `invest 100` waiting in the composer. Once the stage is a quarter visible the clock runs:
// the confirm presses itself after a beat unless the visitor does first, then the scenes play and loop; choosing a scene
// plays it and stops the loop. A pointer resting on the stage, focus inside it, or the page's `paused` switch holds the
// clock where it is. With reduced motion (or no IntersectionObserver) nothing plays: every scene stops at its confirm,
// and pressing it shows the rest whole.
//
// Every line of a thread is a layout-animated list item on spring A: when a new bubble lands or a full thread anchors
// to its newest line, the lines already there glide up instead of snapping. Lines are keyed by run, so a new scene
// mounts fresh rather than gliding one thread's bubbles into another's. The portfolio card catches one glass glint as
// it arrives, and the receipt unrolls out of the thread like thermal paper, its lines and dots printing in order.
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { MotionConfig, motion } from "motion/react";
import { useFocalMark } from "../lib/theme.ts";
import { irisDots } from "../lib/dots.ts";
import { SPRING_UI } from "../lib/motion.ts";
import { DotMix, DotRow, OddsGrid } from "./Dots.tsx";
import { HorizonChart } from "./HorizonChart.tsx";
import "./stage.css";

type Card = "portfolio" | "holding" | "event";

export interface Receipt {
  /** What settled, line by line: label and amount. */
  lines: readonly (readonly [string, string])[];
  total: readonly [string, string];
  /** An example signature, shortened the way Solscan prints one. */
  tx: string;
  dots: number;
  stamp: string;
}

type Step = { wait: number } & (
  | { kind: "text"; from: string; text: string }
  | { kind: "card"; from: "focal"; card: Card }
  | { kind: "filled"; from: "focal"; text: string; dots: number; note: string }
  | { kind: "tap"; target: number }
  /** The visitor's move: a typed amount (`text`) or a 👍 tapback on message `tap`, waiting in the composer as `action`. */
  | { kind: "confirm"; from: "you"; action: string; text?: string; tap?: number }
  | { kind: "receipt"; from: "focal"; receipt: Receipt }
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
    key: "invest",
    label: "Invest",
    thread: DM,
    stamp: "Today 9:02 AM",
    steps: [
      { wait: 300, kind: "text", from: "you", text: "ai stocks, gold, and sol stay bid on rate cuts, no memes" },
      { wait: 1400, kind: "card", from: "focal", card: "portfolio" },
      { wait: 1100, kind: "confirm", from: "you", action: "invest 100", text: "invest 100" },
      { wait: 1300, kind: "filled", from: "focal", text: "filled. $99.82 invested across 3 assets.", dots: 3, note: "3 assets filled" },
      {
        wait: 900,
        kind: "receipt",
        from: "focal",
        receipt: {
          lines: [
            ["NVDA long 1x", "$33.28"],
            ["XAU gold 1x", "$33.27"],
            ["SOL spot", "$33.27"],
          ],
          total: ["Filled", "$99.82"],
          tx: "5Hq8…v9Ta",
          dots: 3,
          stamp: "9:02 AM",
        },
      },
    ],
  },
  {
    key: "analysts",
    label: "Analysts",
    thread: DM,
    stamp: "Today 2:18 PM",
    steps: [
      { wait: 1100, kind: "text", from: "focal", text: "nvidia analyst — nvda is up 12% since entry (+$3.99)." },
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
      { wait: 1000, kind: "text", from: "dev", text: "no shot" },
      { wait: 1300, kind: "text", from: "focal", text: "priced that on solana if anyone wants in." },
      { wait: 900, kind: "card", from: "focal", card: "event" },
      { wait: 1100, kind: "confirm", from: "you", action: "invest 20", text: "invest 20" },
      { wait: 1200, kind: "filled", from: "focal", text: "filled. yes on fed cuts in december $20.", dots: 1, note: "1 position filled" },
      { wait: 1100, kind: "text", from: "dev", text: "fade 20" },
      { wait: 1200, kind: "text", from: "focal", text: "filled. no on fed cuts in december $20. sam's in on yes, dev faded it for $20. both sides are on the board." },
      {
        wait: 900,
        kind: "receipt",
        from: "focal",
        receipt: {
          lines: [
            ["sam · yes at 62¢", "$20.00"],
            ["dev · no at 38¢", "$20.00"],
          ],
          total: ["On the board", "$40.00"],
          tx: "3kWz…Qp7c",
          dots: 2,
          stamp: "4:53 PM",
        },
      },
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
      { wait: 1200, kind: "text", from: "you", text: "pay dev" },
      { wait: 1100, kind: "text", from: "focal", text: "sam, $21 to dev from your focal wallet. 👍 to send." },
      { wait: 1000, kind: "confirm", from: "you", action: "👍 Send $21", tap: 4 },
      { wait: 1100, kind: "filled", from: "focal", text: "paid. $21 usdc, sam to dev, on chain. sam's square with dev.", dots: 1, note: "1 payment settled" },
      {
        wait: 900,
        kind: "receipt",
        from: "focal",
        receipt: {
          lines: [
            ["sam → dev", "$21.00"],
            ["token", "USDC"],
          ],
          total: ["Sent", "$21.00"],
          tx: "2Ty4…Lm8e",
          dots: 1,
          stamp: "8:31 PM",
        },
      },
    ],
  },
];

/** How long focal "types" before a line lands, inside that line's wait. */
const TYPING = 650;
/** How long a finished scene holds before the next one plays. */
const DWELL = 4200;
/** How long a looping scene leaves its confirm for the visitor before pressing it itself. */
const OFFER = 2600;

/** How long a looping scene runs from step `from` to the next scene. */
const sceneMs = (scene: Scene, from: number) =>
  scene.steps.slice(from).reduce((ms, s) => ms + s.wait + (s.kind === "confirm" ? OFFER : 0), 0) + DWELL;
const typed = (step: Step | undefined) => !!step && "from" in step && step.from === "focal";
/** Where a still scene stops for the visitor: its confirm, or its end. */
const stopAt = (scene: Scene) => {
  const i = scene.steps.findIndex((s) => s.kind === "confirm");
  return i >= 0 ? i : scene.steps.length;
};
/** The opening: Invest up to its confirm, on the stage from first paint. */
const OPENING = stopAt(SCENES[0]!);

function useStageMotion(root: RefObject<HTMLElement | null>) {
  const [visible, setVisible] = useState(false);
  const [still, setStill] = useState(true);
  useEffect(() => {
    const el = root.current;
    const reduce = typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!el || reduce || typeof IntersectionObserver === "undefined") return;
    setStill(false);
    const io = new IntersectionObserver(([entry]) => setVisible(!!entry && entry.intersectionRatio >= 0.25), { threshold: [0, 0.25, 0.5] });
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

export function ChatStage({
  className,
  paused = false,
  onConfirm,
  onScene,
  anchor = false,
}: {
  className?: string;
  /** The page's pause switch: holds the clock and any auto-confirm. */
  paused?: boolean;
  /** Every confirm, pressed by the visitor or by the loop. */
  onConfirm?: () => void;
  /** The scene now showing, by index into SCENES. */
  onScene?: (index: number) => void;
  /** Marks the slab as the hero field's core. */
  anchor?: boolean;
}) {
  const base = useId();
  const root = useRef<HTMLDivElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const log = useRef<HTMLOListElement>(null);
  const { still, visible: onScreen } = useStageMotion(root);
  const [held, setHeld] = useState(false);
  const [auto, setAuto] = useState(true);
  // Holding pauses the loop; a scene someone chose plays out under their pointer.
  const playing = onScreen && !paused && !(held && auto);
  const after = useHeldClock();
  const [at, setAt] = useState(0);
  const [shown, setShown] = useState(OPENING);
  const [typing, setTyping] = useState(false);
  // Bumps each time a scene starts, so the progress line restarts with it.
  const [run, setRun] = useState(0);
  const scene = SCENES[at]!;
  const next = scene.steps[shown];
  const pending = next?.kind === "confirm" ? next : null;
  const confirmRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!playing) return;
    const id = `${run}:${shown}:${typing}`;
    if (next) {
      if (next.kind === "confirm") {
        // The visitor's move. A looping scene offers it for a beat, then presses it itself; a chosen one waits.
        if (!auto) return;
        return after(id, next.wait + OFFER, () => confirmRef.current());
      }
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

  useEffect(() => {
    onScene?.(at);
  }, [at]);

  function confirm(byVisitor: boolean) {
    if (!pending) return;
    // A visitor who presses it has taken the stage: the scene plays out under their pointer and the loop stops.
    if (byVisitor) setAuto(false);
    setTyping(false);
    setShown((n) => (still ? scene.steps.length : n + 1));
    onConfirm?.();
  }
  confirmRef.current = () => confirm(false);

  function choose(i: number) {
    setAuto(false);
    setTyping(false);
    setAt(i);
    setShown(still ? stopAt(SCENES[i]!) : 0);
    setRun((r) => r + 1);
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? SCENES.length - 1 : step ? (at + step + SCENES.length) % SCENES.length : -1;
    if (to < 0) return;
    e.preventDefault();
    choose(to);
    tabs.current[to]?.focus();
  }

  // A thread reads from the top, under its timestamp, as Messages does; once it outgrows the stage it anchors to the
  // newest line and the oldest leave from the top, whole: a line pushed past the top edge is hidden, never sliced.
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
      trim(el);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [at, shown, typing]);
  useLayoutEffect(() => {
    if (log.current) trim(log.current);
  }, [full]);

  const visible = scene.steps.slice(0, shown);
  const taps = new Set(visible.flatMap((s) => (s.kind === "tap" ? [s.target] : s.kind === "confirm" && s.tap !== undefined ? [s.tap] : [])));
  const complete = shown >= scene.steps.length;
  const replayable = complete && scene.steps.some((s) => s.kind === "confirm") && (still || !auto);
  // Lines on the stage at first paint stand still; only the ones that arrive after it animate in.
  const settled = run === 0 ? OPENING : 0;

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={root}
        className={`stage${still ? "" : " stage-live"}${onScreen ? " stage-on" : ""}${className ? ` ${className}` : ""}`}
        data-aperture-anchor={anchor || undefined}
        onPointerEnter={(e) => e.pointerType === "mouse" && setHeld(true)}
        onPointerLeave={() => setHeld(false)}
        onFocus={() => setHeld(true)}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setHeld(false)}
      >
        <div className="stage-bar">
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
                {i === at && (
                  <motion.span layoutId={`${base}-pill`} className="stage-pill" transition={SPRING_UI} aria-hidden="true">
                    {auto && !still && (
                      <span
                        key={run}
                        className="stage-progress"
                        style={{ animationDuration: `${sceneMs(s, settled)}ms`, animationPlayState: playing ? "running" : "paused" }}
                      />
                    )}
                  </motion.span>
                )}
                <span className="stage-tab-label">{s.label}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="stage-surface" role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${at}`}>
          <ThreadHead thread={scene.thread} />
          <ol ref={log} className={`thread${full ? " thread-full" : ""}`} role="log" aria-live="off" aria-label={`${scene.label}: an iMessage thread with focal`}>
            <motion.li key={`${run}:time`} layout="position" transition={SPRING_UI} className="msg-time">
              iMessage · {scene.stamp}
            </motion.li>
            {visible.map((step, i) => {
              if (step.kind === "tap" || (step.kind === "confirm" && step.text === undefined)) return null;
              if (step.kind === "receipt") {
                return (
                  <motion.li key={`${run}:${i}`} layout="position" transition={SPRING_UI} className={`msg msg-in msg-wide msg-print${i >= settled ? " msg-new" : ""}`}>
                    <ReceiptCard receipt={step.receipt} />
                  </motion.li>
                );
              }
              const prev = visible
                .slice(0, i)
                .reverse()
                .find((s) => s.kind !== "tap" && !(s.kind === "confirm" && s.text === undefined));
              const named = scene.thread.group && step.from !== "you" && !(prev && "from" in prev && prev.from === step.from);
              return (
                <Message
                  key={`${run}:${i}`}
                  from={step.from}
                  fresh={i >= settled}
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
                  {step.kind === "confirm" && step.text}
                  {step.kind === "card" && <ChatCard card={step.card} />}
                  {step.kind === "filled" && step.text}
                </Message>
              );
            })}
            {typing && (
              <li className="msg msg-in msg-new msg-typing" aria-hidden="true">
                <span className="bubble">
                  <IrisTyping />
                </span>
              </li>
            )}
          </ol>
        </div>
        <div className="stage-composer">
          {pending ? (
            <button type="button" className="stage-send" aria-label={pending.action} onClick={() => confirm(true)}>
              <span className="stage-send-draft">
                {pending.tap !== undefined ? (
                  <>
                    <ThumbsUp className="stage-send-thumb" /> {pending.action.replace("👍 ", "")}
                  </>
                ) : (
                  pending.action
                )}
              </span>
              <span className="stage-send-hint">your move · tap to confirm</span>
              <span className="stage-send-go" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="16" height="16">
                  <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            </button>
          ) : (
            <span className="stage-field" aria-hidden="true">
              iMessage
            </span>
          )}
          {replayable && (
            <button type="button" className="stage-replay" onClick={() => choose(at)}>
              Replay
            </button>
          )}
        </div>
      </div>
    </MotionConfig>
  );
}

/**
 * Marks the lines a full thread has pushed past its top edge (`data-cut`, hidden), never the newest. Read from layout
 * offsets (the thread is their offset parent), so a line mid-glide is judged where it will rest, not where it is.
 */
function trim(el: HTMLElement) {
  const full = el.classList.contains("thread-full");
  const top = parseFloat(getComputedStyle(el).paddingTop);
  const lines = [...el.children] as HTMLElement[];
  lines.forEach((li, i) => li.toggleAttribute("data-cut", full && i < lines.length - 1 && li.offsetTop < top - 1));
}

/** Messages' own header: the avatar beside the thread's name, compact on the slab. */
function ThreadHead({ thread }: { thread: Scene["thread"] }) {
  const mark = useFocalMark();
  return (
    <header className="thread-head">
      {thread.group ? (
        <span className="thread-faces" aria-hidden="true">
          {["m", "d", "j"].map((c) => (
            <span key={c}>{c}</span>
          ))}
        </span>
      ) : (
        <img src={mark} alt="" width={30} height={30} />
      )}
      <span className="thread-title">{thread.title}</span>
      <span className="thread-chip" aria-hidden="true">
        {thread.group ? "group · 4" : "dm"}
      </span>
    </header>
  );
}

function Message(props: {
  from: string;
  /** Arrived after first paint, so it animates in. */
  fresh: boolean;
  name: string | null;
  tapped: boolean;
  wide: boolean;
  sheen?: boolean;
  receipt: ReactNode;
  children: ReactNode;
}) {
  const out = props.from === "you";
  return (
    <motion.li
      layout="position"
      transition={SPRING_UI}
      className={`msg ${out ? "msg-out" : "msg-in"}${props.fresh ? " msg-new" : ""}${props.wide ? " msg-wide" : ""}${props.sheen ? " msg-sheen" : ""}`}
    >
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
    </motion.li>
  );
}

/** The iris, thinking: a small phyllotaxis whose dots brighten in a spiral while focal writes. */
const TYPING_DOTS = irisDots(34);
function IrisTyping() {
  return (
    <svg className="iris-typing" viewBox="0 0 100 100" width="26" height="26" aria-hidden="true">
      {TYPING_DOTS.map((d, i) => (
        <circle key={i} cx={d.x} cy={d.y} r={d.r * 1.25} style={{ "--i": i } as CSSProperties} />
      ))}
      <circle className="iris-typing-pupil" cx="50" cy="50" r="11" />
    </svg>
  );
}

/** A monochrome thumbs-up, drawn rather than the yellow emoji: 1em square, in the text's colour. */
export function ThumbsUp({ className }: { className?: string }) {
  return (
    <svg className={`thumb${className ? ` ${className}` : ""}`} viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true">
      <path fill="currentColor" d="M1.5 7h2.75v7.5H1.5zM5.75 14.5V7.2l2.8-5c.3-.5.85-.65 1.35-.4.8.4 1.2 1.3 1 2.15L10.3 6.5h3.15c.95 0 1.65.9 1.4 1.8l-1.25 5c-.2.7-.8 1.2-1.5 1.2z" />
    </svg>
  );
}

/**
 * An on-chain receipt, printed like thermal paper: what settled, the example signature, and where to verify it. Each
 * printed row carries its place (--row) so the stage and the vault can print it line by line.
 */
const row = (n: number) => ({ "--row": n }) as CSSProperties;
export function ReceiptCard({ receipt, className }: { receipt: Receipt; className?: string }) {
  const n = receipt.lines.length;
  return (
    <span className={`receipt${className ? ` ${className}` : ""}`}>
      <span className="receipt-head" style={row(0)}>
        <span className="receipt-brand">focal · on-chain receipt</span>
        <span className="num">{receipt.stamp}</span>
      </span>
      <span className="receipt-lines">
        {receipt.lines.map(([what, amount], i) => (
          <span key={what} className="receipt-line" style={row(i + 1)}>
            <span>{what}</span>
            <span className="num">{amount}</span>
          </span>
        ))}
      </span>
      <span className="receipt-total" style={row(n + 1)}>
        <span>{receipt.total[0]}</span>
        <span className="num">{receipt.total[1]}</span>
      </span>
      <span className="receipt-foot" style={row(n + 2)}>
        <span className="receipt-tx">
          <span>solana tx</span> <span className="num">{receipt.tx}</span>
        </span>
        <span className="receipt-verify">
          <DotRow count={receipt.dots} />
          <span>verify on solscan ↗</span>
        </span>
      </span>
    </span>
  );
}

/** An example path for the check-in card: flat, a dip, then the climb to +$3.99, NVDA's 12% since entry. */
const CHECKIN_PATH = [100, 100.4, 99.6, 99.1, 100.2, 101.4, 100.9, 102.2, 103.4, 102.8, 104.1, 103.81];

function ChatCard({ card }: { card: Card }) {
  if (card === "portfolio") {
    return (
      <span className="ccard">
        <span className="ccard-title">Rate-cut RWAs &amp; SOL</span>
        <span className="ccard-rows">
          {[
            ["NVDA · RWA Perp 1x", "33.3%"],
            ["XAU · Gold RWA 1x", "33.3%"],
            ["SOL · Spot", "33.3%"],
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
            { venue: "perp", weight: 1 },
            { venue: "perp", weight: 1 },
            { venue: "spot", weight: 1 },
          ]}
          label="equal weights: two 1x RWA perps and one spot holding"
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
        <span className="ccard-title">Rate-cut RWAs &amp; SOL</span>
        <span className="ccard-figure">
          <span className="num">$103.81</span>
          <span className="num tone-gain">▲ +$3.99</span>
        </span>
        <HorizonChart className="ccard-chart tone-gain" values={CHECKIN_PATH} label="example: the portfolio's path since entry, up $3.99" />
        <span className="ccard-foot">reply close to exit.</span>
      </span>
    );
  }
  return (
    <span className="ccard">
      <span className="ccard-title">Fed cuts in December</span>
      <span className="ccard-sub">YES · live event odds</span>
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
