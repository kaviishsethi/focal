// Progressive scroll motion & spring presets for focal V2.
// Critical guarantee (B2 fix): nothing may ever rest below opacity 1.
// Elements start visible ("still"); below-the-fold motion triggers smoothly on intersection
// and includes a hard safety fallback so no full-page capture or fast scroll ever stalls dimmed.
import { useEffect, useState, type RefObject } from "react";

export const SPRING_UI = { type: "spring" as const, stiffness: 420, damping: 34 };
export const SPRING_OBJECT = { type: "spring" as const, stiffness: 220, damping: 26 };
export const EASE_OUT = [0.16, 1, 0.3, 1] as const;

/** True where motion is wanted and the browser supports IntersectionObserver. False in jsdom tests. */
export function canMove(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
    typeof IntersectionObserver !== "undefined"
  );
}

export type Reveal = "still" | "wait" | "go";

/**
 * Triggers a crisp arrival animation ("go") when an element scrolls into view without ever
 * holding resting elements at dimmed opacity in full-page captures or slow networks.
 */
export function useReveal(el: RefObject<Element | null>): Reveal {
  const [state, setState] = useState<Reveal>("still");
  useEffect(() => {
    const node = el.current;
    if (!node || !canMove()) return;
    if (node.getBoundingClientRect().top < window.innerHeight * 0.92) {
      setState("go");
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setState("go");
        io.disconnect();
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    io.observe(node);
    const safety = window.setTimeout(() => {
      setState((curr) => (curr === "still" ? "go" : curr));
    }, 1200);
    return () => {
      io.disconnect();
      window.clearTimeout(safety);
    };
  }, [el]);
  return state;
}

/** True while any of `el` is on screen, for loops that should rest off it. Always false without motion. */
export function useOnScreen(el: RefObject<Element | null>): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const node = el.current;
    if (!node || !canMove()) return;
    const io = new IntersectionObserver(([entry]) => setOn(!!entry?.isIntersecting));
    io.observe(node);
    return () => io.disconnect();
  }, [el]);
  return on;
}
