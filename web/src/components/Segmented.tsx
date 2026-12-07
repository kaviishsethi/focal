// One connected control for choosing one of a few: a step, a preset, an amount, a scenario.
// A radio group underneath, so arrow keys move the choice and screen readers hear one control. The chosen option sits
// on one physical thumb that slides between options on a spring (Motion's shared layout); under reduced motion it
// jumps. The thumb is an empty aria-hidden span, so every option's name and text stay exactly its label.
import { useId, useRef, type KeyboardEvent } from "react";
import { motion, useReducedMotion } from "motion/react";
import { SPRING_UI } from "../lib/motion.ts";
import "./brand.css";

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: string;
  disabled?: boolean;
}

export function Segmented<T extends string | number>(props: {
  label: string;
  options: readonly SegmentedOption<T>[];
  value: T | null;
  onChange: (value: T) => void;
  /** "stack" lets long labels wrap to one per row on narrow screens. */
  layout?: "row" | "stack";
  className?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const thumb = useId();
  const still = useReducedMotion();
  const enabled = props.options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
  const current = props.options.findIndex((o) => o.value === props.value);

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step || enabled.length === 0) return;
    e.preventDefault();
    const at = Math.max(0, enabled.indexOf(current));
    const next = enabled[(at + step + enabled.length) % enabled.length]!;
    props.onChange(props.options[next]!.value);
    refs.current[next]?.focus();
  }

  return (
    <div
      role="radiogroup"
      aria-label={props.label}
      className={`seg${props.layout === "stack" ? " seg-stack" : ""}${props.className ? ` ${props.className}` : ""}`}
      onKeyDown={onKey}
    >
      {props.options.map((o, i) => {
        const on = o.value === props.value;
        return (
          <button
            key={String(o.value)}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={o.disabled}
            tabIndex={on || (current < 0 && i === enabled[0]) ? 0 : -1}
            className="seg-option"
            onClick={() => props.onChange(o.value)}
          >
            {on && <motion.span layoutId={thumb} className="seg-thumb" aria-hidden="true" transition={still ? { duration: 0 } : SPRING_UI} />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
